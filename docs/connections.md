# API 连接

## 服务商

OpenAI、自定义（OpenAI 兼容）、Claude、DeepSeek、Google AI Studio、Moonshot AI、OpenCode Go、OpenRouter、SiliconFlow、xAI、Z.AI，以及不消耗额度的「模拟」连接（离线试用界面和流程，不产生真实回复）。只支持 Chat Completion，没有 Text Completion。

服务端按协议分三个适配器：OpenAI 兼容（`src/server/llm/openai.ts`）、Anthropic（`anthropic.ts`）、Gemini（`gemini.ts`）。Google AI Studio 走 Gemini 自己的 API，支持思考、带 thought signature 的工具调用、Google 搜索和图片输出。

各服务商的设置参照 ST：OpenRouter 有带名称、排序和厂商分组的模型列表、备用模型、上游顺序与回退、量化、OAuth 登录、剩余额度、middle-out 以及 Min P／Top A／重复惩罚、最大提示词花费；SiliconFlow 和 Z.AI 可选接入点。预设里的设置按来源显示，与 ST 相同。

OpenCode Go 是订阅制网关，所有模型都走它的 OpenAI 兼容地址 `https://opencode.ai/inference/go/openai/v1`（原生接口是 Anthropic 或 Responses 的模型由网关转换）。它要求客户端报出自己的名字，并为每段对话带一个固定的会话 ID，否则拒绝请求（400 MissingSessionID）。发往 `opencode.ai` 的请求（包括指向该地址的自定义连接）自动带上 `User-Agent: myTavern/<版本>` 和 `x-opencode-session`。会话 ID 由模型名加提示词中不变的前缀（到最后一个缓存断点为止）算出，前缀不变就落到同一个上游，提示词缓存也能命中。额外参数里填写的同名请求头优先。

## 连接配置

API 面板沿用 ST 的连接配置流程：`<None>` 表示当前连接未绑定配置；编辑表单立即应用，星号表示与已记录配置不同，点「更新」记录当前内容，「重载」恢复已记录内容。创建配置会保留所选密钥，编辑时可选择需要记录的字段。首次启动会从 ST 导入连接（包括当前的 API 地址和模型）及其 Chat Completion 连接配置。

斜杠命令：`/profile <名称>` 切换配置，`/model` 查看或切换模型。

## 密钥与代理

- 密钥存在 myTavern 的 `data/secrets.json`，只在服务端读取，浏览器拿不到。首次导入时从 ST 的 `secrets.json` 复制所引用的密钥，之后不再读取 ST 的文件。
- 输入的 API Key 在点「连接」后保存；钥匙按钮用于添加、选择、重命名和删除密钥。
- 各服务商分别记忆地址、模型和凭据。
- 反向代理支持密码与命名预设，代理密码同样只存在服务端。
- `config.json` 的 `allowKeysExposure: true` 允许 STscript 的密钥命令和扩展的 `findSecret` 读出已保存密钥的内容（与 ST 同名设置相同），默认关闭，此时读取只返回空值。扩展按 ST 的密钥名保存的密钥（如图像生成的 `api_key_stability`）见 [图像生成](image-generation.md#密钥接口)。

## 模型、参数与后处理

- 自定义接口缺少模型列表时显示「状态检查已跳过」，可手动填写模型后发送测试消息。
- 额外参数支持 JSON / YAML 请求体、请求头及请求体字段排除。
- 提示词后处理分「带工具／不带工具」两类，会实际影响发送内容及工具注册：选了不带工具的选项，AI 就用不了任何工具，智能体面板会提示。

## 思考的回传

回复的思考和签名随消息保存。发请求时，哪些思考以接口原生格式发回，由预设的 Interleaved Thinking 决定（OpenRouter、自定义、Claude 可选）：

- 「Since Last User Message」（默认）／「Active Tool Chain」：只发回本轮（最后一条用户消息之后）工具调用的思考。工具调用回合没有自己的思考时，前者借用本轮最近一条带思考的回复，后者借用工具链之前那条回复。
- 「Disabled」：不发回。直连 Claude 时本轮工具调用的签名思考照发，否则接口会拒绝请求。
- 「All Messages」：之前每条回复也发回自己的思考。较新的 Claude 模型（Fable 5.1，Opus、Sonnet、Haiku 5.5）只接受前面内容未曾改动的思考块；按深度插入的世界书、注释和提示词每轮都会改动前面的内容，这时请求可能被拒绝。

各接口发回思考的格式：

| 接口 | 格式 |
|---|---|
| Claude | 原样的 `thinking` 和 `redacted_thinking` 块，包括文本为空只有签名的块 |
| OpenRouter | `reasoning_details`；没有时用 `reasoning_content` |
| Google（原生） | 各部分的 `thoughtSignature`，不发思考文本 |
| Google（OpenAI 兼容接口） | 工具调用的 `extra_content.google.thought_signature`，不发思考文本 |
| Groq | `reasoning` |
| Mistral | content 里的 `thinking` 块 |
| xAI | 不发回：Chat Completions 没有这个字段 |
| 其他（DeepSeek、Moonshot、OpenCode Go、智谱、SiliconFlow、阿里云、MiniMax、自定义） | `reasoning_content` |

有的接口另有要求，由适配器自动处理：

- DeepSeek、Kimi K2.7 和 K3（直连或经 OpenCode Go）在带工具的请求里读取之前所有轮次的思考，所以不受上面只发本轮的限制，消息里存有的思考都会发回（Disabled 除外）；工具调用回合没有思考时发空的 `reasoning_content`。
- 阿里云的 Qwen 3.6 及以上和 Kimi 模型，发回思考时自动带上 `preserve_thinking`。

Google 以及 OpenRouter 上的 Gemini 会把普通回复的 thought signature 一并发回。签名只发给生成它的同一模型和接口。

不受接口格式限制的做法是格式化设置里推理模板的「Add to Prompts」：思考用模板的前缀、后缀和分隔符包起来，以文本形式拼到最近几条 AI 消息的正文前面，条数由「Max Additions」决定。已经以原生格式发回的思考不会再以文本重复。

## 常见错误

| 现象 | 可能原因 |
|---|---|
| 401 / 403 | 密钥错误或过期；代理密码错误 |
| 404 | 地址或模型名错误；自定义接口路径不对 |
| 429 | 限流或额度用尽 |
| AI 不调用工具或工具调用失败 | 后处理选了不带工具的选项；接口不支持原生工具调用（会退回文本协议）；工具在智能体面板被关闭 |
| 回复被截断 | 预设的最大回复长度太小 |
| 超出上下文 | 预设的最大上下文小于实际 prompt |

## 实现位置

- 服务商列表、连接配置：`src/core/llm/connections.ts`、`connection-services.json`；按地址识别服务商：`connection-id.ts`
- 服务端适配器：`src/server/llm/`（`openai.ts`、`anthropic.ts`、`gemini.ts`、`mock.ts`）
- 密钥、代理密码与从 ST 导入：`src/server/settings.ts`
- 界面：`src/web/ui/api-panel.tsx`；连接管理器命令：`src/web/st/connection-manager.ts`
- 提示词后处理：`src/core/prompt/postprocess.ts`
