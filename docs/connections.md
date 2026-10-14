# API 连接

## 服务商

OpenAI、自定义（OpenAI 兼容）、Claude、DeepSeek、Google AI Studio、Moonshot AI、OpenRouter、SiliconFlow、xAI、Z.AI，以及不消耗额度的「模拟」连接（离线试用界面和流程，不产生真实回复）。只支持 Chat Completion，没有 Text Completion。

服务端按协议分三个适配器：OpenAI 兼容（`src/server/llm/openai.ts`）、Anthropic（`anthropic.ts`）、Gemini（`gemini.ts`）。Google AI Studio 走 Gemini 自己的 API，支持思考、带 thought signature 的工具调用、Google 搜索和图片输出。

各服务商的设置参照 ST：OpenRouter 有带名称、排序和厂商分组的模型列表、备用模型、上游顺序与回退、量化、OAuth 登录、剩余额度、middle-out 以及 Min P／Top A／重复惩罚、最大提示词花费；SiliconFlow 和 Z.AI 可选接入点。预设里的设置按来源显示，与 ST 相同。

## 连接配置

API 面板沿用 ST 的连接配置流程：`<None>` 表示当前连接未绑定配置；编辑表单立即应用，星号表示与已记录配置不同，点「更新」记录当前内容，「重载」恢复已记录内容。创建配置会保留所选密钥，编辑时可选择需要记录的字段。首次启动会从 ST 导入连接（包括当前的 API 地址和模型）及其 Chat Completion 连接配置。

斜杠命令：`/profile <名称>` 切换配置，`/model` 查看或切换模型。

## 密钥与代理

- 密钥存在 myTavern 的 `data/secrets.json`，只在服务端读取，浏览器拿不到。首次导入时从 ST 的 `secrets.json` 复制所引用的密钥，之后不再读取 ST 的文件。
- 输入的 API Key 在点「连接」后保存；钥匙按钮用于添加、选择、重命名和删除密钥。
- 各服务商分别记忆地址、模型和凭据。
- 反向代理支持密码与命名预设，代理密码同样只存在服务端。
- `config.json` 的 `allowKeysExposure: true` 允许 STscript 的密钥命令读出已保存密钥的内容（与 ST 同名设置相同），默认关闭，此时读取只返回空值。

## 模型、参数与后处理

- 自定义接口缺少模型列表时显示「状态检查已跳过」，可手动填写模型后发送测试消息。
- 额外参数支持 JSON / YAML 请求体、请求头及请求体字段排除。
- 提示词后处理分「带工具／不带工具」两类，会实际影响发送内容及工具注册：选了不带工具的选项，AI 就用不了任何工具，智能体面板会提示。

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
