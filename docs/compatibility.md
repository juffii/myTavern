# 兼容范围与已知限制

## 移植范围

移植层覆盖常用 ST 上下文／事件、STscript、快速回复、宏、正则、作者注释、用户角色和群聊。生成过程按 ST 的顺序和载荷发出 ST 的事件，为 ST 写的扩展和脚本可以像在 ST 里一样挂接生成。酒馆助手（4.12）和提示词模板（1.17.9）作为第三方扩展从 Git 安装后直接运行，所用的 ST 接口见 [扩展](extensions.md#酒馆助手与提示词模板)。

## 生成请求的 ST 线上格式

ST 里有一类扩展不改事件、而是给 `window.fetch` 打补丁，匹配 `/api/backends/<来源>/generate`，直接改写 `body.messages`、`body.tools` 和采样参数，再改写回来的流或 JSON（防截断、请求注入、合成工具调用等）。myTavern 的主对话生成也走这条路：页面把请求投影成 ST 的 chat-completions 线上格式，用 `window.fetch` 发到 `/api/backends/chat-completions/generate`，所以这类扩展能看到并改写它。

- 线上格式由 `src/core/llm/st-wire.ts` 生成，消息用 ST 的 `content` / `tool_calls` / `tool_call_id` 形状，工具用 OpenAI 的 `{type:"function",function:{…}}`，采样参数沿用 ST 的字段名。
- body 里另有 `mytavern`：原始请求、连接配置 id 和线上格式的指纹。指纹一致表示没有扩展改过它，服务端直接用原请求，缓存断点、推理签名、逐条消息的附加信息都不丢；不一致说明被改写过，服务端按线上格式重建请求，扩展丢掉的东西就是不要了。
- 服务端把 provider 事件翻译成 OpenAI 风格的 SSE 分片（非流式则是一个 chat-completions JSON），扩展按 ST 的方式解析和改写；`usage`、图片等 myTavern 自己的事件放在分片的 `mytavern` 字段里，扩展重写流时可能丢掉它们，用量统计仍在服务端独立完成。
- 内联连接（向量、表达式）没有对应的 ST 来源，仍走 `/api/llm/stream`。
- 回归测试：`npm run test:browser:stwire`。

app 自己的其它 API 请求（`/api/chats/…`、`/api/characters/…`、`/api/worldinfo/…`）也走页面上的 `window.fetch`，带 `x-mytavern-app` 标记：权限守卫不会把它们当成工具请求（守卫认的是 app 自己构造的请求参数对象，不是这个公开的标记，脚本伪造标记仍会被检查），补丁型扩展却能像在 ST 里一样看到并改写它们。回归测试：`npm run test:browser:appfetch`。

扩展直接调用 ST 的生成接口（`getContext().sendStreamingRequest`、`ChatCompletionService`、ST 模块里的 `sendStreamingRequest`）时，请求按 ST 的形状发出，流式结果与 ST 一样返回生成器函数（调用 `generator()` 再迭代）；`sendGenerationRequest` 返回完整答案。这些请求（以及卡里的脚本直接 POST 到 `/api/backends/chat-completions/generate` 的 ST 形状请求）和 myTavern 自己的请求一样处理：按 `chat_completion_source` 走对应提供商的适配器，套用缓存断点规则，回复写进生成日志，用量记入统计（来源为「ST API」）。请求发往当前连接的地址时，沿用这个连接的附加请求头、请求体和密钥；发往别的地址（`custom_url`、`reverse_proxy`）时只用请求里给的。提示词后处理和 ST 一样只看请求自己的 `custom_prompt_post_processing`（按 `char_name`、`user_name` 合并），不用连接的设置。密钥和 ST 一样：有 `reverse_proxy` 时用 `proxy_password`，否则用 `secret_id` 指定的已存密钥（即 ST 密钥接口给出的 id），都没有时用同地址连接的密钥。回归测试：`npm run test:browser:stapi`。

`getContext().streamingProcessor` 跟随当前生成：`isStreaming`、`isFinished`、`isStopped`、`messageId`、`abortController`（abort 即停止生成）和 `generator`（与 ST 一样是生成器函数，`generator()` 按 ST 的形状产出 `{ text, swipes, state, logprobs }` 分片）。`GENERATION_STARTED` 与 ST 一样会等监听器执行完再组装提示词，所以在监听器里消费 `generator()` 要另起异步任务，不能直接 await。回归测试：`npm run test:browser:streaming`。

## 预设正则与 SPreset 绑定

预设自带的 `extensions.regex_scripts` 和 SPreset 扩展写在 `extensions.SPreset.RegexBinding.regexes` 里的绑定正则，都会进入生成时的预设正则列表（同名以预设自带的那份为准，见 `src/core/st/preset-regex.ts`）。和 ST 一样，预设正则要先在正则面板里允许这个预设，否则不会运行。

`extensions.SPreset.FinalRequestProcessing` 已实现：预设里那段 `({ request }) => request` 会在请求发出前运行，拿到 ST 形状的请求（`messages` / `tools` / 采样参数），返回的请求就是真正发出去的那份；脚本在隔离沙箱里执行，只有信任过的预设（与酒馆助手预设脚本共用信任列表）才会跑。回归测试：`npm run test:browser:spreset`。

`extensions.SPreset.OutputPreprocessing` 的文本形式也已实现：`({ buffer, final, state }) => ({ output, hold, state })` 逐块处理回复流，`hold` 会扣住末尾直到生成结束。`consumeToolCalls` 的工具调用形式同样可用：模型返回的 tool_calls 被截下，交给预设的 `toolCallFormatter({ calls, defaultText })` 变成正文，工具调用不会进入 agent 循环。回归测试：`npm run test:browser:spresetout`、`npm run test:browser:spresetconsume`。

`extensions.SPreset.ChatSquash` 已实现：最新一条用户输入之前的历史按 `user_prefix`/`char_prefix`、后缀、分隔符合并成一条消息（角色取 `role`），`prefix_system`/`suffix_system` 包住整段，`squashed_post_script` 在沙箱里对这段文本做后处理；`conditional_enabled` + `conditional_tag` 只在该标签出现时合并。回归测试：`npm run test:browser:spresetsquash`。

`extensions.SPreset.MessageInjections` 已实现：启用的条目在请求末尾追加一条 assistant 消息（`reasoning` 作为内容、`toolCalls` 作为工具调用），随后是它们 `toolResults` 对应的 tool 消息，用来强制一轮工具调用或预填助手回合。回归测试：`npm run test:browser:spresetinject`。

SPreset 的处理顺序：`ChatSquash` → `MessageInjections` → `FinalRequestProcessing` → 发送；`OutputPreprocessing` 处理回来的流（文本形式或 `consumeToolCalls`）。已用社区预设 Meowssiah 1.9.12 做过端到端验证：整套 SPreset 链路能跑通一次生成，其中的 ChatSquash 配置在 FinalRequestProcessing 关闭时能看到历史合并结果（该预设的 final 脚本会按自己的指令重建消息，所以它开着时最终请求以它为准）。回归测试：`npm run test:browser:meow`。仍未实现：ChatSquash 的 `separate_chat_history`、`stop_string`、`parse_clewd`、`re_split` 细节开关。

第三方扩展可以加载（见 [extensions.md](extensions.md)），但只能用到 myTavern 实现了的 ST 接口，深度依赖 ST 内部状态或界面的扩展可能部分失效，部分兼容 API 仍为占位实现。

ST 的 PromptManager 注入路径已接通：`scripts/PromptManager.js` 提供 ST 的 `INJECTION_POSITION` 常量，`scripts/openai.js` 的 `promptManager` 是带 `serviceSettings`（当前预设）、`preparePrompt` 和 `getPromptCollection` 的活动对象；扩展包装 `getPromptCollection` 添加的提示词（小白X 的提示词注入等）在生成拦截器之后、组装之前由 `collectPromptManagerInjections` 经 `setExtensionPrompt` 进入本次请求，下一轮自动清除。预设文件按 ST 语义原样保存：`prompt_order` 行与条目上的未知字段（如小白X 的 `xiaobai_ext.scheduledTasks`、其他扩展存在预设里的数据）加载后保留、往返不丢。扩展自查更新调用的 ST 端点 `POST /api/extensions/version` 也已实现（见 [extensions.md](extensions.md)）。

扩展 `import` 的 ST 模块（`script.js`、`scripts/utils.js`、`scripts/extensions.js` 等）由服务端按所跟随 ST 版本的导出表生成，未实现的导出会变成调用时警告的占位。页面上的 `globalThis.__myTavernMissingExports` 按模块列出这些占位，便于定位缺口；`npm run test:browser:stmodules` 守着已实现的导出不被改回占位。已补齐 `scripts/utils.js` 的常用工具（Stopwatch、RateLimiter、incrementString、stringToRange、convertValueType、convertTextToBase64…）、`script.js` 的设置/上下文查询（`getSettings`、`getStoppingStrings`、`getMaxContextTokens`、`baseChatReplace`、`active_character` 等）、`scripts/variables.js` 的局部/全局变量读写与增减、`scripts/group-chats.js` 的读取与删除接口、`scripts/tags.js` 的标签定义/映射读写（`getTagsList`、`addTagsToEntity`、`removeTagFromEntity`、`renameTagKey`、`sortTags`、`searchCharByName`、`TAG_FOLDER_*`、`tag_filter_type` 等）以及 `scripts/personas.js` 的人格列表与描述读写（`getUserAvatars`、`setUserAvatar`、`setPersonaDescription`、`persona_description_positions` 等）。`scripts/slash-commands.js` 与 `scripts/chats.js` 也补齐了常用项：脚本发出的系统/旁白消息、消息名与头像解析、脚本暂停/停止、数组参数校验、隐藏与显示消息、创建者注释格式化等。`scripts/power-user.js` 的上下文预设、聊天样式、停止字符串（含临时停止字符串，真正参与下一次请求）、模糊搜索与实体排序，`scripts/openai.js` 的端点/推理档位/冗余度枚举、当前预设与提示词位置、世界书格式化、错误解析和若干只读辅助也已接上。`script.js` 的角色/群组状态函数（`setCharacterId`、`setCharacterName`、`setActiveCharacter`、`setActiveGroup`、`select_selected_character`、`updateMessageElement`、`duplicateCharacter` 等）、`scripts/tokenizers.js` 的 tokenizer 常量与 `decodeTextTokens`、`scripts/extensions/regex/engine.js` 的正则读取与预设/角色正则允许开关也已实现。`scripts/group-chats.js` 的群聊读写（群头像、历史聊天、成员角色卡与深度提示、成员查找、新建/删除/改名/保存群聊）与 `scripts/world-info.js` 的条目读取、排序、关键词拆分、原始值记录也已接上。`scripts/utils.js` 又补了一批无副作用的工具：角色/人格查找、`getFreeName`、`getFileBuffer`、`isSameFile`、`isExternalUrl`、`urlContentToDataUri`、`formatTime`、`getReadableText`、DOM 数据集与可见性、排序、缩略尺寸计算、长按/动画辅助等。`scripts/secrets.js` 是 ST 的密钥客户端，走与 ST 相同的 `/api/secrets/*`（见 [图像生成](image-generation.md#密钥接口)）。

社区扩展实际调用的其余导出也已按 ST 的行为实现：
- `script.js`：`setExternalAbortController`（停止按钮同时中止扩展自己的请求）、`isChatSaving`、`processCommands`、`createRawPrompt`、`extractMessageBias`、`reloadMarkdownProcessor`、`getSlideToggleOptions`、`doNavbarIconClick` 和 itemized prompts（`itemizedPrompts`、`findItemizedPromptSet`、`promptItemize` 等，按聊天保存在浏览器的 `SillyTavern_Prompts` 存储里，与 ST 相同）。
- `scripts/macros/macro-system.js`：ST 1.19 的宏注册表（`macros.register`、`registerMacroAlias`、参数与返回类型校验）、宏引擎的前／后处理器，`getContext().macros` 就是它。
- `scripts/world-info.js`：`checkWorldInfo`（扫描传入的聊天，按 ST 的位置分桶返回 `worldInfoBefore`、`worldInfoAfter`、`EMEntries`、`WIDepthEntries`、`ANBeforeEntries`、`ANAfterEntries`、`outletEntries`）、`getWorldInfoPrompt`、异步无参的 `getSortedEntries`、`moveWorldInfoEntry`。
- `scripts/PromptManager.js`：ST 的 `Prompt`、`PromptCollection` 类；`promptManager` 另有 `getPromptById`、`getPromptOrderForCharacter`、`addPrompt`、`saveServiceSettings` 等。
- 其他：`scripts/util/AccountStorage.js`（按账号保存的小设置，存在 `settings.json` 的 `accountStorage`）、`scripts/sse-stream.js`、`scripts/bookmarks.js` 的分支（ST 的 `Branch #n` 命名与 `extra.branches`）、`scripts/extensions/regex/engine.js` 的按类型读写脚本、`scripts/f-localStorage.js`、`scripts/loader.js`、`scripts/slash-commands.js` 的 `promptQuietForLoudResponse`、STscript 的 `SlashCommandBreakController` 等类、`scripts/textgen-settings.js` 与 `scripts/instruct-mode.js` 的常量和格式化函数，以及 `scripts/chats.js` 的数据库接口（见 [数据库](data-bank.md)）。

剩下的占位（ST 1.19 的 1364 个导出中约 510 个）集中在 Text Completion、NovelAI、TTS 等不在范围内的功能和 ST 自己的界面内部函数；对 68 个社区扩展（ST 内容索引中的扩展，以及小白X、RUBY、st-memory-enhancement、LALib）的导入扫描中，没有扩展用到它们。`npm run test:browser:stparity` 守着上面这些导出。

- quiet 和自定义生成使用独立上下文。依赖全局状态的 prompt 钩子禁止重叠准备／递归生成，并明确报错，不等待递归锁。
- 提示词预览不运行任意扩展 JavaScript，模板和自定义宏可能显示未求值原文。回复上的「提示词」按钮可查看实际发送的 prompt。
- 界面文字使用 ST 自己的语言文件（按 ST 的 `data-i18n` 键查找），ST 没有的文字由 `src/web/strings/` 补充。

`SillyTavern.getContext()` 的键位与所跟随的 ST 版本对齐：ST 的 135 个键全部存在，API 形状的键是真函数（`tests/st-context-keys.json` 是键表，`npm run test:browser:stcontext` 守着它）。myTavern 另有自己的辅助 API，ST 扩展不读它们也不受影响。

设置与生成过程中的 ST 事件按 ST 的参数发出：`PRESET_CHANGED`（`{ apiId, name }`）、`PERSONA_CHANGED`（avatar）、`CHATCOMPLETION_SOURCE_CHANGED` / `CHATCOMPLETION_MODEL_CHANGED`（来源 / 模型），以及每次回复结束时的 `STREAM_REASONING_DONE`（reasoning、毫秒时长、messageId、state）。群聊与界面类同样对齐：`GROUP_CHAT_CREATED`、`GROUP_MEMBER_DRAFTED`（角色 id）、`CHARACTER_FIRST_MESSAGE_SELECTED`（`{ input, output, character }`，可写：改 `output` 即替换群聊成员的问候语）、`MOVABLE_PANELS_RESET`、`CHARACTER_DUPLICATED`（`{ oldAvatar, newAvatar }`）、`CONNECTION_PROFILE_DELETED`（连接配置对象）、`PERSONA_RENAMED`（`{ avatarId, oldName, newName }`）、`OAI_PRESET_EXPORT_READY`（预设对象）、`OAI_PRESET_IMPORT_READY`（`{ data, presetName }`）、`PRESET_RENAMED_BEFORE` / `PRESET_RENAMED`（`{ apiId, oldName, newName }`）、`SECRET_WRITTEN` / `SECRET_EDITED` / `SECRET_DELETED`（脚本密钥 key）。世界书扫描后的 `WORLDINFO_SCAN_DONE` 给出 ST 形状的 `{ state, new, activated: { entries, text }, sortedEntries, recursionDelay, budget, timedEffects }`，**可写**：监听器增删 `activated.entries` 或改条目内容，本次 prompt 的重建会跟着变（事件按 ST 的同步方式派发，异步监听器在 `await` 之后的修改不保证生效）。`OAI_PRESET_CHANGED_BEFORE` 同样可写：监听器改 `event.preset` 后应用的就是改过的预设，把 `event.savePreset` 置真会把改动写回预设文件（与 ST `onSettingsPresetChange` 一致）。回归测试：`npm run test:browser:stevents`、`test:browser:steventsgroup`、`test:browser:stwi`、`test:browser:stwiwrite`、`test:browser:stpresetbefore`、`test:browser:stdupe`。

`saveSettingsDebounced` 与 ST 一样在最后一次调用 1 秒后保存一次，`saveSettings` 立即保存；保存到达服务端后发出 `SETTINGS_UPDATED`（失败不发），扩展可以用它确认设置已落盘。服务端另提供 ST 形状的 `POST /api/characters/chats`（角色的聊天列表，`simple` 时为 `{ file_name, file_id }`）和 `POST /api/chats/group/get`（按聊天 id 取群聊的 JSONL 行）。回归测试：`npm run test:browser:steventsextra`、`test:browser:stmodules`。

已实测的社区扩展：龙血玄黄·数据库（shujuku 1.3.7）在 myTavern 中加载无报错，表格写入、世界书注入、进入提示词、手动与自动填表、刷新后保留均正常。小白X（LittleWhiteBox 3.2.8）加载无报错，全部模块开启后聊天正常；剧情规划（Ena Planner）的规划、预览、发送整条链路正常（它经 `/api/backends/chat-completions/generate` 的反向代理调用独立 API）；它的服务器插件 `littlewhitebox-server` 在 myTavern 中加载，状态、签名运行包加载、按日期分文件夹保存图片和回环自检均正常。

生成拦截器拿到的是本次消息的副本（与 ST 的 `coreChat` 相同）：拦截器改副本的文字不影响 `{{lastUserMessage}}`、`{{lastMessage}}` 等聊天宏，它们读保存的消息；被拦截器移出本次提示词的消息（如上下文压缩）也不再出现在这些宏里。

## Token 计数

按模型选择 SillyTavern 对应的 tokenizer：OpenAI 使用相同的 BPE 编码，Claude／Llama 等使用 ST 的 WebTokenizers／SentencePiece 库及 ST 的模型文件（首次用到时从 GitHub 上 myTavern 所跟随的 ST 版本下载到 `data/_cache/tokenizers`）。未知模型回退到 GPT-3.5 tokenizer；Qwen2／DeepSeek 等额外模型优先读取 ST 缓存，缺失时下载到 myTavern 的 `data/_cache`，下载失败时与 ST 一样回退到 Llama 3。

界面计数、世界书预算、历史裁剪及脚本 token API 使用同一套计数，`getTextTokens` 返回真实 token ID。服务商返回的实际 usage 仍单独保留。

页面主线程不运行 tokenizer：计数在后台的计数 worker 里进行（worker 无法加载的 tokenizer 改由服务端计数）。组装 prompt 前先用估算值跑一遍，找出还没算过的文本交给 worker，算好后再正式组装，所以生成时不会因计数卡住页面。与 ST 的 `tokenCache` 一样，每个聊天的计数存在浏览器的 IndexedDB 里（`myTavern_TokenCounts`，键为 tokenizer 加 ST `getStringHash` 文本哈希），打开聊天时载入，每次生成结束后保存，刷新页面后不必重算。扩展的同步 `getTokenCount` 在缓存未命中时与 ST 一样向服务端发同步请求。

## 不在范围内

- Text Completion 和 TTS。
- Extras API，以及依赖它的扩展和功能。
- NovelAI 和 AI Horde（包括图像生成中的这两个来源）。
- ST 内置的图片描述（caption）、摘要、翻译、图库、token 计数、资源下载扩展。
- 不保证所有真实角色卡、模板、第三方扩展或远程模型均已验收。

## 实现位置

- `SillyTavern.getContext()` 与 ST 全局变量：`src/web/st/context.ts`、`st-compat.ts`、`globals.ts`
- 生成事件的顺序：`src/core/session.ts` 开头的注释
- 生成请求的 ST 线上格式：`src/core/llm/st-wire.ts`（投影与重建）、`src/web/api.ts`（发出与解析）、`src/server/index.ts` 的 `stWireGenerate`
- `scripts/openai.js` 的 prompt 与请求接口：`src/web/st/openai-prompt.ts`、`chat-completion.ts`，`ChatSession.prepareOpenAIMessages`；脚本 iframe 的前置脚本：`src/web/st/frame-guard.ts`
- STscript：`src/core/stscript-parser.ts`、`src/web/st/slash.ts`，命令元数据由 `scripts/sync-stscript-metadata.mjs` 从 ST 源码生成
- Token 计数：`src/core/tokens.ts`、`src/web/st/tokenizers.ts`、`src/server/tokenizers.ts`
- 社区扩展用到的 ST 导出：`src/web/st/st-modules.ts`、`st-parity.ts`、`macro-registry.ts`、`itemized-prompts.ts`、`account-storage.ts`
- 服务器插件：`src/server/plugins.ts`；数据库：见 [data-bank.md](data-bank.md)；图像生成与密钥：见 [image-generation.md](image-generation.md)
- 移植来源：`src/core/stscript-parser.NOTICE.md`
