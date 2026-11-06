# 兼容范围与已知限制

## 移植范围

移植层覆盖常用 ST 上下文／事件、STscript、酒馆助手 iframe、提示词模板、快速回复、宏、正则、作者注释、用户角色和群聊。生成过程按 ST 的顺序和载荷发出 ST 的事件，为 ST 写的扩展和脚本（酒馆助手脚本、MVU、提示词模板）可以像在 ST 里一样挂接生成。

第三方扩展可以加载（见 [extensions.md](extensions.md)），但只能用到 myTavern 实现了的 ST 接口，深度依赖 ST 内部状态或界面的扩展可能部分失效，部分兼容 API 仍为占位实现。

- quiet 和自定义生成使用独立上下文。依赖全局状态的 prompt 钩子禁止重叠准备／递归生成，并明确报错，不等待递归锁。
- 提示词预览不运行任意扩展 JavaScript，模板和自定义宏可能显示未求值原文。检查器可查看实际发送的 prompt。
- 酒馆助手的 `generateRaw` / `generate`：`custom_api` 通过 myTavern 自己的服务商适配器发送（Claude、Google AI Studio 走各自的原生接口），用量照常记录；不填地址和密钥时用当前连接，只换模型和参数。myTavern 补充了 `custom_api.key_profile`（使用某个连接配置的密钥，按配置 id，密钥只在服务端读取）和 `custom_api.post_processing`（提示词后处理）；未指定连接时使用当前连接的后处理，与 ST 相同。`ordered_prompts` 里可以写工具步骤（OpenAI 格式：带 `tool_calls` 的 assistant 消息，带 `tool_call_id` 的 `tool` 消息），由脚本自己执行工具循环；消息的 `content` 也可以是 ST 的内容数组（文字和 `image_url` 图片），工具结果的也可以，图片由适配器按各接口的方式发送；消息带 `cache: true` 时，在它的末尾设缓存断点；assistant 消息可以带上 `should_return_reasoning` 返回的 `reasoning` 和 `reasoning_signature`，由适配器按接口的要求发回。
- 界面文字使用 ST 自己的语言文件（按 ST 的 `data-i18n` 键查找），ST 没有的文字由 `src/web/strings/` 补充。

## Token 计数

按模型选择 SillyTavern 对应的 tokenizer：OpenAI 使用相同的 BPE 编码，Claude／Llama 等使用 ST 的 WebTokenizers／SentencePiece 库及 ST 的模型文件（首次用到时从 GitHub 上 myTavern 所跟随的 ST 版本下载到 `data/_cache/tokenizers`）。未知模型回退到 GPT-3.5 tokenizer；Qwen2／DeepSeek 等额外模型优先读取 ST 缓存，缺失时下载到 myTavern 的 `data/_cache`，下载失败时与 ST 一样回退到 Llama 3。

界面计数、世界书预算、历史裁剪及脚本 token API 使用同一套计数，`getTextTokens` 返回真实 token ID。服务商返回的实际 usage 仍单独保留。

## 不在范围内

- Text Completion 和 TTS。
- Extras API，以及依赖它的扩展和功能。
- 数据库（Data Bank）和文件附件。
- 不保证所有真实卡、模板、第三方扩展或远程模型均已验收。

## 实现位置

- `SillyTavern.getContext()` 与 ST 全局变量：`src/web/st/context.ts`、`st-compat.ts`、`globals.ts`
- 生成事件顺序：`src/core/session.ts` 开头的注释
- 酒馆助手：`src/web/st/th/`；提示词模板：`src/web/st/ejs/`
- STscript：`src/core/stscript-parser.ts`、`src/web/st/slash.ts`，命令元数据由 `scripts/sync-stscript-metadata.mjs` 从 ST 源码生成
- Token 计数：`src/core/tokens.ts`、`src/web/st/tokenizers.ts`、`src/server/tokenizers.ts`
- 移植来源：`src/core/stscript-parser.NOTICE.md`
