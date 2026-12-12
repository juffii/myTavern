# 兼容范围

本页按领域列出 myTavern 对 SillyTavern 生态的兼容情况：读写哪些数据格式，向扩展提供哪些 SillyTavern 接口，服务器回应哪些 SillyTavern 的 HTTP 接口，跟随哪个 SillyTavern 版本，支持哪些对话补全来源，以及明确没有实现的部分。读者主要是扩展作者和想把现有 SillyTavern 内容搬到 myTavern 的用户。

## 跟随的 SillyTavern 版本

myTavern 的兼容层跟随 SillyTavern 1.19.0。这个版本号来自同步脚本 `scripts/sync-st.ts` 从 SillyTavern 发行版中取得的文件（见[参与开发](/dev/contributing)），myTavern 的 `/version` 接口据此返回 `SillyTavern:1.19.0:myTavern`，扩展清单中的 `minimum_client_version` 也与它比较。

同步取得的内容包括：SillyTavern 各脚本模块的导出名称、`lib.js` 与 `constants.js`、样式表、内置扩展的 HTML 模板、zh-cn 与 zh-tw 语言文件、连接面板的模型列表，以及新用户的默认对话补全预设。界面文字因此与 SillyTavern 的中文翻译一致。

## 数据格式

myTavern 的用户文件夹 `data/default-user` 按 SillyTavern 用户目录的结构组织，下列格式与 SillyTavern 相同，可以直接互相使用。配置了 SillyTavern 数据目录时，SillyTavern 的角色卡、世界书和预设以只读方式显示在 myTavern 中，见[使用 SillyTavern 的数据](/guide/sillytavern-data)。

| 内容 | 格式 |
|---|---|
| 角色卡 | PNG（读取 `ccv3` 或 `chara` 文本块，保存时两者都写）与 JSON；V1、V2（`chara_card_v2`）、V3（`chara_card_v3`）都能读取；内嵌世界书（`character_book`）导入时可一并导入。导入还接受 YAML、CHARX 和 BYAF，压缩包里的表情、背景、图片和 BYAF 的场景按 SillyTavern 的位置保存 |
| 世界书 | SillyTavern 的世界书 JSON，位于 `worlds` |
| 预设 | SillyTavern 的对话补全预设 JSON，含提示词顺序和预设绑定的正则，位于 `OpenAI Settings` |
| 聊天 | JSONL，第一行为聊天头信息，之后每行一条消息；角色聊天在 `chats/<角色>/`，群聊在 `group chats`，群组定义在 `groups` |
| 正则 | SillyTavern 正则脚本的 JSON；全局、预设范围和角色卡范围（`extensions.regex_scripts`）三种位置都支持 |
| 快速回复 | SillyTavern 的快速回复集 JSON，位于 `QuickReplies` |
| 主题 | SillyTavern 的主题 JSON，位于 `themes` |
| 背景与用户角色头像 | 图片文件，位于 `backgrounds` 与 `User Avatars` |
| 向量索引 | SillyTavern `vectors` 文件夹的格式，位于 `data/default-user/vectors` |

## 扩展接口

第三方扩展在 myTavern 中面对的是 SillyTavern 的页面环境：

- `SillyTavern.getContext()`：具有 SillyTavern 1.19.0 上下文的全部键。聊天、聊天元数据、角色列表、`extensionSettings`、扩展提示词等是活的对象，与 SillyTavern 一样可以直接修改。
- 页面全局对象：jQuery 3.5.1、jQuery UI、toastr、select2 等 SillyTavern 以页面脚本加载的库，以及 `_`（lodash）、`YAML`、`z`（zod）、`showdown`、`DOMPurify`、`hljs` 和 `SillyTavern`。
- SillyTavern 脚本模块：扩展按相对路径导入的模块（`script.js`、`scripts/extensions.js`、`scripts/popup.js`、`scripts/world-info.js`、`scripts/slash-commands/SlashCommandParser.js` 等）由 myTavern 的服务器回应，导出与 SillyTavern 1.19.0 同路径模块相同的全部名称。已实现的名称绑定到 myTavern 的实现，并像 SillyTavern 的 `let` 绑定一样随状态变化；尚未实现的名称仍可导入，被调用时在控制台打印 `[myTavern] SillyTavern's <名称> (<模块>) is not available in myTavern`，不会使扩展整体加载失败。
- 事件：`eventSource` 与 `event_types` 使用 SillyTavern 的事件名，在对应的时机以相同的参数发出。`CHAT_COMPLETION_PROMPT_READY` 和 `CHAT_COMPLETION_SETTINGS_READY` 的处理函数可以改写提示词里的消息，工具调用和工具结果除外：它们按原样发给模型，工具读到的文件里即使有宏或模板也不会被求值。
- 斜杠命令与 STscript：STscript 语法（管道、闭包、变量、宏等）由 myTavern 自己的解析器实现，命令声明和帮助文本取自 SillyTavern。扩展可以用 `SlashCommandParser.addCommandObject` 和 `registerSlashCommand` 注册命令。
- 宏：SillyTavern 的宏，以及 SillyTavern 1.19 宏引擎的注册接口（`macros.register` 等）；扩展注册的宏在所有替换宏的地方生效。
- 生成：`generate`、`generateQuietPrompt`、`generateRaw`、`sendStreamingRequest`、`ChatCompletionService` 与 `ConnectionManagerRequestService`；`ToolManager` 的函数工具注册；清单中的 `generate_interceptor`。生成请求以 SillyTavern 的格式经过 `/api/backends/chat-completions/generate`，通过修改 `window.fetch` 改写请求的扩展能看到并替换它。
- 扩展清单：`loading_order`、`js`、`css`、`i18n`、`minimum_client_version`、`requires`、`dependencies`、`hooks`、`generate_interceptor` 按 SillyTavern 的规则处理，详见[安装与管理扩展](/extensions/installing)。

## 服务器回应的 SillyTavern 接口

扩展和角色卡脚本直接请求的 SillyTavern HTTP 接口，myTavern 的服务器以相同的请求和响应格式回应：

| 类别 | 接口 |
|---|---|
| 角色卡 | `/api/characters/all`、`/get`、`/create`、`/edit`、`/edit-avatar`、`/edit-attribute`、`/merge-attributes`、`/rename`、`/duplicate`、`/export`、`/delete`、`/import`、`/chats` |
| 聊天 | `/api/chats/get`、`/save`、`/rename`、`/delete`、`/search`、`/group/get`、`/group/save`、`/group/info`、`/group/delete`、`/import`、`/group/import`、`/export`、`/recent` |
| 群组 | `/api/groups/all`、`/create`、`/edit`、`/delete` |
| 世界书 | `/api/worldinfo/get`、`/edit`、`/list`、`/import`、`/delete` |
| 预设 | `/api/presets/save`、`/delete`、`/restore`（`apiId` 为 `openai`、`instruct`、`context`、`sysprompt`、`reasoning`） |
| 主题、快速回复与界面布局 | `/api/themes/save`、`/delete`；`/api/quick-replies/save`、`/delete`；`/api/moving-ui/save` |
| 设置 | `/api/settings/get`、`/save`、`/make-snapshot`、`/get-snapshots`、`/load-snapshot`、`/restore-snapshot` |
| 生成与分词 | `/api/backends/chat-completions/generate`、`/status`、`/process`、`/bias`；`/api/tokenizers/<分词器>/encode`、`/decode`、`/api/tokenizers/openai/count` |
| 文件与图片 | `/api/files/upload`、`/verify`、`/delete`、`/sanitize-filename`；`/api/images/upload`、`/list`、`/folders`、`/delete` |
| 头像与背景 | `/api/avatars/get`、`/upload`、`/delete`；`/api/backgrounds/all`、`/folders`、`/upload`、`/rename`、`/delete` |
| 图片元数据 | `/api/image-metadata`、`/all`、`/cleanup`、`/folders/get`、`/folders/create`、`/folders/update`、`/folders/set-thumbnails`、`/folders/assign`、`/folders/unassign`、`/folders/delete` |
| 资源 | `/api/assets/get`、`/download`（只从[配置](/admin/configuration)的 `whitelistImportDomains` 列出的网站下载）、`/delete`、`/character` |
| 统计与聊天备份 | `/api/stats/get`、`/recreate`、`/update`；`/api/backups/chat/get`、`/download`、`/delete` |
| 模型与额度列表 | `/api/openrouter/models/providers`、`/models/multimodal`、`/models/embedding`、`/credits`；`/api/nanogpt/credits`、`/models/providers`；`/api/openai/electronhub/models`、`/chutes/models/embedding`、`/nanogpt/models/embedding`、`/siliconflow/models/embedding`、`/workers-ai/models/embedding` |
| 扩展 | `/api/extensions/discover`、`/install`、`/update`、`/delete`、`/version`、`/branches`、`/switch`、`/move` |
| 密钥 | `/api/secrets/read`、`/write`、`/view`、`/find`、`/rotate`、`/rename`、`/delete`、`/settings` |
| 图像生成 | `/api/sd/…`、`/api/openai/generate-image`、`/generate-video`、`/api/google/generate-image`、`/generate-video`、`/api/openrouter/models/image`、`/image/generate` |
| 向量 | `/api/vector/insert`、`/query`、`/query-multi`、`/list`、`/delete`、`/purge`、`/purge-all` |
| 搜索 | `/api/search/visit`、`/transcript`、`/searxng` |
| 服务器插件 | `/api/plugins/<id>/…` |
| 其他 | `/api/content/importURL`、`/importUUID`、`/api/ping`、`/csrf-token`、`/version`、`/thumbnail`、`/proxy/<地址>`（需要在[配置](/admin/configuration)里开启 `enableCorsProxy`） |

静态资源也在 SillyTavern 的地址上：`/characters/`、`/backgrounds/`、`/User Avatars/`、`/user/images/`、`/user/files/`、`/assets/`、`/script.js`、`/lib.js`、`/scripts/…`，第三方扩展在 `/scripts/extensions/third-party/<文件夹>/`。

`/lib.js` 导出的名称与 SillyTavern 的相同。其中页面自己也在用的库（lodash、DOMPurify、highlight.js、Handlebars、showdown、moment、Fuse、localforage、Popper、yaml 等）就是页面的那一份实例，与 `window._`、`window.DOMPurify` 等全局变量是同一个对象；其余的库（chevrotain、morphdom、seedrandom 等）由 `/lib.js` 自带。扩展第一次导入 `/lib.js` 时，highlight.js 会补齐完整的语言列表。

## 对话补全来源

| 来源 | 接口类型 |
|---|---|
| OpenAI | OpenAI |
| 自定义（兼容 OpenAI） | OpenAI 兼容接口，可填任意地址 |
| Claude | Anthropic |
| DeepSeek | OpenAI 兼容 |
| Google AI Studio | Gemini |
| Moonshot AI | OpenAI 兼容 |
| OpenCode Go | OpenAI 兼容 |
| OpenRouter | OpenAI 兼容 |
| SiliconFlow | OpenAI 兼容 |
| xAI (Grok) | OpenAI 兼容 |
| Z.AI (GLM) | OpenAI 兼容 |
| 模拟（离线测试） | 不联网的测试来源 |

连接的设置见[连接](/usage/connections)。

## 内置扩展与服务器插件

SillyTavern 的扩展中，myTavern 内置了角色表情、图像生成、Data Bank、快速回复、正则、连接配置和向量存储，另有自己的上下文管理扩展；第三方扩展从 Git 安装，见[安装与管理扩展](/extensions/installing)。SillyTavern 的服务器插件按 SillyTavern 的规则加载，见[服务器插件](/extensions/server-plugins)。

## 不支持的部分

以下内容 myTavern 没有实现：

- 文本补全（Text Completion）API，例如 KoboldAI、Text Generation WebUI 和 NovelAI 的文本生成。`main_api` 始终为 `openai`，`TextCompletionService` 是空对象。
- 上表之外的 SillyTavern 对话补全来源没有专门的连接类型；提供 OpenAI 兼容接口的服务可以用「自定义（兼容 OpenAI）」连接。
- SillyTavern Extras。清单中声明了 `requires`（Extras 模块）的扩展不加载，图像生成中的 Extras 来源不可用。
- 上一节列出的内置扩展之外的 SillyTavern 自带扩展，例如 TTS（语音合成）、总结、聊天翻译和图片描述。`scripts/extensions/shared.js` 中的 `getMultimodalCaption` 等名称只是存根。
- 图像生成的 NovelAI Diffusion 和 Stable Horde 来源。
- 角色表情的本地分类器；表情只能手动设置或由当前连接的 API 识别。
- 向量存储摘要的 Extras 与 WebLLM 来源；摘要只能使用当前连接或自定义连接。
- SillyTavern 的数据清理工具（`/api/data-maid/…`）和 OpenRouter 的授权登录回调（`/callback/openrouter`）；OpenRouter 的密钥在连接里直接填写。
- 通过 SSH 地址安装扩展；只支持 HTTP 和 HTTPS 的 Git 地址。
