# 工具与权限

核心只提供工具机制，不内置世界书检索、掷骰、剧情变量、`emit_message` 或 `wait_for_user`。普通 assistant 输出就是发言。工具由角色卡脚本（酒馆助手）、扩展或 `/tools-register` 注册；写卡助手 [Lyra](lyra.md) 就是用卡内脚本注册了一整套工具。

## 智能体面板

顶栏扳手图标打开的「智能体」面板集中了 myTavern 自己的 agent 设置，与 ST 的格式设置分开：

| 设置 | 说明 |
|---|---|
| 工具调用 | 原生 / 文本协议 / 关闭，对所有连接生效。接口拒绝原生调用时自动改用文本协议重试 |
| 工具调用的权限 | 见 [权限](#权限) |
| 本聊天总是允许 | 列出当前聊天已授予的权限，可逐条撤回 |
| 工具调用递归上限 | 每次生成最多向模型发送几次请求（含最终回答），到上限时最后一步不带工具发送；可设为无限。与 AI 回复配置中的同名设置相同 |
| 消息显示 | 时间线 / 折叠 / SillyTavern 样式 / 隐藏 |
| 撤销工具改动 | 见 [撤销工具改动](#撤销工具改动) |
| 可用工具 | 当前已注册的工具及注册来源，可单独关闭某个工具（不再提供给模型）。开关只对当前注册的工具有效，工具注销后开关清除 |

提示词后处理选了「不带工具」的选项时，面板会提示：此时 AI 用不了任何工具。

## 注册工具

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

- 支持 `shouldRegister`、`formatMessage`、`displayName`、`stealth`，以及 `/tools-register`、`/tools-unregister`、`/tools-list`、`/tools-invoke` 命令。
- `action` 返回字符串原样交给模型，其他值转为 JSON；返回 `[{ type: 'text', text }, { type: 'image_url', image_url: { url } }]` 这样的内容数组时，图片也会交给模型。
- 卡内脚本注册的工具在脚本卸载（切换聊天）时自动注销。
- 每次请求重新筛选工具；历史结果不随注销消失。
- 停止后不会启动剩余工具或后续请求，已执行的外部动作不能回滚；中断且结果未知的调用不会自动重跑。

酒馆助手变量接口用于兼容原脚本，MVU 的解析、更新和回滚继续由卡中的原 MVU 脚本负责。

## 权限

AI 能做什么由每个聊天自己的权限决定。工具调用执行期间，下列操作只要本聊天还没允许，就会在输入框上方询问：

- 读取或编辑世界书、预设、角色卡（编辑含新建、改名、删除，并包含读取）；
- 执行斜杠命令（显示命令原文）；
- 修改或删除聊天消息；
- 试玩角色卡（在后台运行它的脚本并向 AI 发送请求，见 [试玩沙盒](#试玩沙盒)）；
- 在本机运行命令（显示命令原文，见 [本机命令与工作区](#本机命令与工作区)）。

询问面板显示要做的事、发起的工具和参数，可选「允许」（本次回复内有效）、「本聊天内总是允许」、「拒绝」（按 1／2／3，Esc 拒绝），拒绝时可在输入框写理由。被拒绝的读写会报错，错误信息连同理由交给 AI，AI 据此继续作答，聊天中该调用标为「已拒绝」；停止生成会关闭面板并按拒绝处理。「总是允许」的权限存在聊天文件里，分支会一起带走。

权限模式在智能体面板里设置：

| 模式 | 行为 |
|---|---|
| 询问（默认） | 本聊天未允许的操作都询问 |
| 自动接受 | 不询问，但本机命令仍询问 |
| 跳过权限 | 什么都不询问，包括本机命令 |

用户自己的操作和不在工具调用中的脚本不受影响；不在工具调用中的脚本完全不能运行本机命令。

### 拦截范围

拦截覆盖 myTavern 的读写入口、酒馆助手接口和主页面及脚本 iframe 发往服务器的请求（含 ST 的 `/api/worldinfo/*`、`/api/characters/get`）。同步读取接口（如 `getPreset()`）不能等待回答：未允许时先报错并发起询问，用户回答后工具重试即可。直接读取内存中的数据（如 `characters[i].data`、`getCharData()`）无法拦截。

脚本与网页同源、权限相同，这套机制防止 AI 通过正常工具越权，不能约束恶意脚本。是否运行角色卡脚本仍以脚本信任设置为准：打开内嵌了酒馆助手脚本或局部正则的角色卡时会询问是否允许运行（脚本拥有与页面相同的权限，可以访问网络），之后可在扩展抽屉里修改。

## 撤销工具改动

工具写入角色卡、世界书、预设或聊天变量时，调用上会记下被改动的值（改动前的值和改动后的哈希），随消息保存。重新生成、swipe、删除消息或候选、建立分支时，可以撤销被丢弃消息里的工具改动。智能体面板里选择「总是询问」（默认）、「总是撤销」或「从不撤销」。

- 从最新的改动开始逐个值撤销。之后又被手动或其他聊天改过的值视为冲突，默认跳过。
- 删除的角色卡和角色卡改名不能撤销（图片和聊天无法随之恢复）。
- 斜杠命令的动作不会撤销；脚本自己的动作只有记录到消息上才会撤销（见下）。

脚本可以把自己的改动记录到指定消息上，与工具改动一起撤销。这两个函数是 myTavern 在酒馆助手接口上的补充：

- `recordChanges(message_id, run)`：执行 `run`，把它改动的聊天变量、角色卡、世界书和预设记录到该消息当前显示的候选上（`extra.mytavern.changes`），返回 `run` 的结果。聊天变量按执行前后的差异记录，期间其他来源的改动也会被算进去，所以 `run` 里只放这次写入。
- `rollbackChanges(message_ids, { ask, swipes, action })`：撤销这些消息上工具和脚本做的改动，等同于 myTavern 在重新生成、删除前做的事。`ask` 默认为真，按智能体面板的设置询问、撤销或跳过，`action` 是询问框按钮上的动作名；为假时直接撤销。`swipes` 为真时包括所有候选的改动。用户取消时返回 `false`。

实现见 `src/core/agent/changes.ts`（纯逻辑）和 `src/web/st/changes.ts`（记录与执行）。

## 本机命令与工作区

在 `config.json` 里设置 `"allowShell": true` 并重启后，工具可以通过 `SillyTavern.getContext().shell(command, { timeout })` 在本机运行命令。默认关闭，因为页面里的任何脚本（包括角色卡脚本）都能像界面一样访问服务端，服务端无法区分两者。

- 命令只能在工具调用中运行，并按权限模式询问（只有「跳过权限」或本聊天总是允许命令时才不问）。命令以用户自己的权限运行。
- shell 默认是 bash（Windows 上为 Git Bash，找不到时用 PowerShell），可用 `shellPath` 指定。
- 超时默认 120 秒，最多 600 秒，超时或停止生成会结束整个进程树。每个输出流最多保留约 30000 字符，超出时保留开头和结尾。
- 命令在工作区 `data/workspace/` 中启动，环境变量有 `MYTAVERN_URL`、`MYTAVERN_AUTH`（`用户名:密码`）、`MYTAVERN_ROOT`、`MYTAVERN_DATA`、`MYTAVERN_LIBRARY`、`MYTAVERN_WORKSPACE`；`PATH` 前面加上了 `scripts/bin` 和 `node_modules/.bin`。

工作区是工具自己的文件夹（脚本、笔记、中间结果），通过 `getContext().workspace` 的 `list`、`read`、`dataUrl`、`write`、`remove`、`move` 读写，不需要询问。

### mt-eval

`scripts/bin/mt-eval` 在一个只读的 myTavern 页面（与试玩相同的沙盒）里运行 JavaScript 并打印结果，供命令行使用：酒馆助手、MVU、EJS 和 prompt 组装只存在于页面里。

```bash
mt-eval --card "<角色卡>" --preset "<预设>" --start -e 'const p = await sandbox.preview("看看四周"); return p.lore'
```

代码是一个 async 函数体，可用 `ctx`（`getContext()`）、`TH`（酒馆助手函数）、`sandbox`（`start` / `preview` / `send`）和 `print`。选项还有 `--connection`（连接配置名）、`--worldbook`（额外的全局世界书，可重复）、`--greeting`、`--vars`、`--width` / `--height`、`--shot` / `--selector`（截图）、`--timeout`。需要 Chrome 或 Edge（`MYTAVERN_BROWSER` 可指定其他 Chromium）。完整说明见 `scripts/mt-eval.mjs` 开头的注释。

## 试玩沙盒

`getContext().playtest` 让工具在后台试玩一张角色卡：一个隐藏 iframe 里的 myTavern 副本用指定预设打开这张卡，开一个永不保存的新聊天，卡的脚本、正则、MVU 和提示词模板照常运行。

- `start` 开始（或沿用）试玩，`send` 真实发送一轮并等待回复与变量更新，`preview` 返回下一轮将发送的 prompt 而不发送。
- 选项：`preset` 预设（必填）；`connection` 连接配置的 id，默认为当前连接；`worldbooks` 额外作为全局世界书加载的书名，默认不加载任何全局世界书，只用卡自己的世界书。这些只在沙盒里生效，页面自己的预设、连接和全局世界书不变。
- 同一张卡、预设、连接、全局世界书和开场白再次调用时接着上次继续；换其中任何一项、传入 `variables` 或切换当前聊天时重新开始。
- 沙盒读取真实数据但不修改：发往服务器的写入被拦下并列出；世界书、角色卡和预设的写入只保存在内存里，供卡的脚本读回。本地存储也是内存中的覆盖层。第三方扩展不加载（safemode）。
- 试玩会运行卡的脚本并产生真实请求，需要「试玩」权限。

实现见 `src/web/st/playtest.ts`、`sandbox.ts`、`sandbox-guard.ts`。

## 实现位置

- agent 循环（原生／文本协议、递归上限、停止）：`src/core/agent/loop.ts`；工具注册：`registry.ts`、`tools.ts`
- 权限模型：`src/core/agent/permissions.ts`；拦截与询问面板：`src/web/st/permissions.ts`
- 撤销工具改动：`src/core/agent/changes.ts`、`src/web/st/changes.ts`
- 本机命令与工作区：`src/server/shell.ts`、`src/web/st/shell.ts`；mt-eval：`scripts/mt-eval.mjs`
- 试玩沙盒：`src/web/st/playtest.ts`、`sandbox.ts`、`sandbox-guard.ts`
- 智能体面板：`src/web/ui/agent.tsx`
