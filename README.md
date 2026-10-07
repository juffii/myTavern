# myTavern

以整个对话作为 agent 会话、兼容 SillyTavern 生态的角色扮演前端。直接读写 SillyTavern 的数据目录：角色卡、世界书、预设、聊天记录都是原文件，两边可以交替使用。

## 启动

需要 Node.js 20+。

```bash
npm install
npm run dev        # 开发模式：http://localhost:5173
# 或
npm run build && npm start   # 单进程：http://127.0.0.1:8100
```

Windows 下也可以直接双击 `Start.bat`。需要本机装有 SillyTavern（界面样式与库从它的 `public/` 目录加载）。

首次启动会生成 `config.json`：

| 字段 | 说明 |
|---|---|
| `stDataDir` | SillyTavern 用户数据目录，如 `D:/sillytavern/SillyTavern/data/default-user`（会自动探测） |
| `port` / `host` | 服务端口，默认 `8100` / `127.0.0.1` |
| `dataDir` | myTavern 自己的数据（设置、备份），默认 `./data` |

连接配置会从 ST 导入（包括当前的 API 地址和模型），API Key 直接复用 ST 的 `secrets.json`，只在服务端读取，浏览器拿不到。设置里还有一个「模拟」连接，不消耗额度，用来离线试用。

API 面板沿用 ST 的连接配置流程：`<None>` 表示当前连接未绑定配置；编辑表单立即应用，星号表示与已记录配置不同，点「更新」记录当前内容，「重载」恢复已记录内容。创建配置会保留所选密钥，编辑时可选择需要记录的字段；首次导入也会读取 ST 的 Chat Completion 连接配置及其指定密钥。

输入的 API Key 在点「连接」后存入 myTavern，钥匙按钮用于添加、选择、重命名和删除密钥。各服务商分别记忆地址、模型和凭据，反向代理支持密码与命名预设，代理密码同样只存在服务端。自定义接口缺少模型列表时显示「状态检查已跳过」，可手动填写模型后发送测试消息。额外参数支持 JSON / YAML 请求体、请求头及请求体字段排除；后处理的「带工具／不带工具」选项会实际影响发送内容及工具注册。

## Prompt 与世界书

整个聊天是一份持续保存的 agent 会话。预设继续决定 Main、角色定义、World Info、Chat Examples、Chat History、历史后提示等结构；Chat History 包含完整正文、工具调用／结果及已提供的绿灯附件。没有待执行动作时等待用户输入。

预设条目的「锚定」决定放置位置和求值时机，默认「原位置」：与 ST 相同，按提示词顺序放置、每次请求重新求值，Chat History 后的条目因此位于本次工具结果之后。设为「附在本轮输入」的条目紧随最新用户输入，在该输入首次生成时求值并随其存档；工具步骤、continue、swipe、重生成复用这份渲染，条目的内容、角色、启用状态或顺序改动后重新求值。下一条用户输入使用新的渲染；旧渲染保留在原消息中，回到该处建立分支时恢复。assistant 条目、Main 和深度注入不参与锚定。提示词管理器底部的锚形按钮可把 Chat History 后的条目一次切换为附在本轮输入。

| 内容 | 行为 |
|---|---|
| 蓝灯 | 保留原常驻位置；世界书聊天中深度改为历史消息前／后 |
| 旧蓝灯 `@depth` | 统一按历史消息前解释，保留原 ST 字段 |
| 普通绿灯 | 关键词触发后附在最新真实 user 后；保存首次提供的正文，再次命中复用 |
| 工具读取世界书 | 内容保留在工具结果中，核心不再复制为 system 世界书 |
| Outlet | 保留预设／模板按名称主动取值，与普通绿灯附件分开 |
| 其他深度注入 | 预设、作者注释、角色注释、persona 和脚本继续使用原深度语义 |

保留扫描深度、次要关键词、递归、概率、组选择及 sticky／cooldown／delay。附件不额外增加扫描楼层。裁剪只改变本次发送窗口，不删除存档，也不自动摘要；再次命中时可按预算重新选入原附件及所属消息，保持原顺序，不另存副本。

编辑旧 user 只修改正文，不自动重生成、删除后续消息或执行旧工具。另有消息菜单的显式分支功能。swipe 选择对应候选的工具链，continue 保留当前候选历史。

## 工具与脚本

核心只提供工具机制，不内置世界书检索、掷骰、剧情变量、`emit_message` 或 `wait_for_user`。普通 assistant 输出就是发言。

```js
SillyTavern.getContext().registerFunctionTool({
  name: 'echo',
  description: 'Repeat the supplied text.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
  action: ({ text }) => text,
});
```

支持 `shouldRegister`、`formatMessage`、`displayName`、`stealth` 和 `/tools-register` 等命令。每次请求重新筛选工具；历史结果不随注销消失。明确不支持原生工具的端点可退回文本协议。停止后不会启动剩余工具或后续请求，已执行的外部动作不能回滚；中断且结果未知的调用不会自动重跑。

酒馆助手变量接口用于兼容原脚本，MVU 的解析、更新和回滚继续由卡中的原 MVU 脚本负责。

## 兼容与验证

Token 计数按模型选择 SillyTavern 对应的 tokenizer：OpenAI 使用相同的 BPE 编码，Claude／Llama 等使用 ST 的 WebTokenizers／SentencePiece 库及本机模型文件。未知模型回退到 GPT-3.5 tokenizer；Qwen2／DeepSeek 等额外模型优先读取 ST 缓存，缺失时下载到 myTavern 的 `data/_cache`，下载失败时与 ST 一样回退到 Llama 3。界面计数、世界书预算、历史裁剪及脚本 token API 使用同一套计数，`getTextTokens` 返回真实 token ID。服务商返回的实际 usage 仍单独保留。

移植层覆盖常用 ST 上下文／事件、STscript、酒馆助手 iframe、提示词模板、快速回复、宏、正则、作者注释和用户角色，不等于完整加载所有第三方扩展，部分兼容 API 仍为占位实现。

- quiet 和自定义生成使用独立上下文。依赖全局状态的 prompt 钩子禁止重叠准备／递归生成，并明确报错，不等待递归锁。
- 提示词预览不运行任意扩展 JavaScript，模板和自定义宏可能显示未求值原文。检查器可查看实际发送的 prompt。
- 群聊、Text Completion、TTS、通用第三方扩展加载器不在范围内；不保证所有真实卡、模板或远程模型均已验收。
- 新聊天仍为 ST JSONL，工具记录使用 `extra.tool_invocations`，附件和归属放在 `extra.mytavern`。原 ST 可读取文件，但不实现 myTavern 的新世界书附件及位置语义。

## 数据与安全

- 首次启动时把 ST 的设置复制一份（扩展设置、用户设置、用户角色、世界书设置、全局正则、背景、作者注释默认值），之后两边各自独立，myTavern **不会写 ST 的 settings.json**；需要时可在「用户设置 → 重新从 SillyTavern 导入设置」。
- 角色卡、世界书、预设、聊天是同一份文件，两边都能看到改动；聊天每次覆盖前备份到 `data/backups/`。**不要在 ST 和 myTavern 里同时打开同一个聊天编辑。**
- 打开内嵌了酒馆助手脚本或局部正则的角色卡时会询问是否允许运行（脚本拥有与页面相同的权限，可以访问网络）；之后可在扩展抽屉里修改。
- AI 回复配置里的修改会自动保存到预设文件。

## 开发

```
src/core/       与运行环境无关的引擎：ST 格式、宏、正则、世界书扫描、prompt 组装与历史裁剪、agent 循环、会话
src/server/     Hono 服务：ST 数据目录读写、设置、LLM 代理（OpenAI 兼容 / Anthropic / 模拟），并在 ST 的路径上提供 ST 的静态资源
src/web/st/     ST 兼容层：页面状态、事件、消息渲染、斜杠命令、SillyTavern.getContext、快速回复、主题
src/web/st/th/  酒馆助手移植；src/web/st/ejs/ 提示词模板移植
src/web/ui/     React 面板（以 portal 渲染进 index.html 里 ST 结构的抽屉）和页面外壳
tests/          单元测试，以及对本机 ST 数据的只读集成测试
```

```bash
npm test            # 单元测试 + 本机 ST 数据集成测试（找不到 ST 目录时跳过）
npm run typecheck
npm run build
npm run test:browser # 独立测试目录 + Mock；需本机 Chrome/Edge，或设置 BROWSER_EXECUTABLE
npm run test:browser:regex # 正则界面、持久化、ST 样式和手机布局
npm run test:browser:qr # 快速回复编辑、绑定、自动执行、脚本、导入导出、失败恢复和手机布局
npm run test:browser:api # 隔离本地接口：连接配置、密钥、代理、取消、状态与手机布局
npx tsx scripts/dump-prompt.ts "角色.png" "预设名"   # 打印某张卡的完整 prompt
```

## 许可

`src/web/st/th/` 移植自 JS-Slash-Runner（Aladdin Free Public License），`src/web/st/ejs/` 移植自 ST-Prompt-Template（AGPL-3.0），ST 兼容层参照 SillyTavern（AGPL-3.0）实现。分发 myTavern 时需遵守这些许可证。
