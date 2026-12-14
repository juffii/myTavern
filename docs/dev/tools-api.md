# 注册 AI 工具

本页面向脚本和扩展的作者，说明怎样注册一个 AI 可以调用的工具：注册接口和各个字段、返回值和结果的保存方式、工具访问资源时权限怎样判定、改动怎样才能撤销，以及工具可以使用的文件、命令、标签页和预览接口。内置助手 Lyra 的全部工具都是用这套接口写的，源码在 `examples/lyra/src/`，可以当作参考实现。

## 注册和撤销

工具通过 SillyTavern 上下文对象上的 `registerFunctionTool` 注册，接口和 SillyTavern 的函数工具一致，另外多了一个 `readOnly` 字段。酒馆助手脚本、扩展和页面里的任何代码都可以调用。

```js
const ctx = SillyTavern.getContext();

ctx.registerFunctionTool({
  name: 'RollDice',
  description: 'Rolls dice and returns each result. Use it whenever the story needs a random outcome.',
  parameters: {
    type: 'object',
    properties: {
      sides: { type: 'integer', description: 'Sides of each die' },
      count: { type: 'integer', description: 'How many dice; default 1' },
    },
    required: ['sides'],
  },
  action: async ({ sides, count = 1 }) =>
    Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides)).join(', '),
});

ctx.unregisterFunctionTool('RollDice');
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | string | 必填。工具名；用已有的名字再注册会替换原来的工具 |
| `description` | string | 给模型看的说明：做什么、什么时候用 |
| `parameters` | object | 参数的 JSON Schema，原样发给模型 |
| `action` | `(args, host?) => unknown` | 必填。执行调用，可以是异步函数。`args` 是解析后的参数；聊天里的调用还会传入 `host`，其中 `host.signal` 在用户停止生成时中止，`host.status(text)` 把调用正在做什么显示在它的卡片上，直到调用结束 |
| `displayName` | string | 可选。显示用的名字 |
| `formatMessage` | `(args) => string` | 可选。调用开始时显示为一条提示；子智能体运行时也用它显示进度 |
| `shouldRegister` | `() => boolean` | 可选，可以异步。每次准备请求时调用，返回假值时这次不向模型提供这个工具 |
| `stealth` | boolean | 可选。调用之后不再请求模型继续，结果也不显示在聊天里 |
| `readOnly` | boolean 或 `(args) => boolean` | 可选，myTavern 特有。声明这次调用只读取，见下文的执行顺序 |

缺少 `name`，或者 `action` 不是函数时，`registerFunctionTool` 抛出错误。注册表的实现在 `src/core/agent/registry.ts`。

## 工具属于哪个应用

myTavern 把每个工具记在注册它的「应用」名下，权限按应用授予，用户在「智能体」面板的「应用权限」里看到的就是这些应用。应用由 `action` 函数是在哪里创建的来判定（`src/web/st/apps.ts`）：

| 注册的位置 | 应用 |
|---|---|
| 角色卡里的酒馆助手脚本 | 这张角色卡（`character:<avatar>`） |
| 预设里的酒馆助手脚本 | 这个预设（`preset:<name>`） |
| 全局的酒馆助手脚本 | 脚本本身（`script:<id>`） |
| 扩展的代码 | 这个扩展，按它的文件夹名（`extension:<folder>`） |
| STscript 的 `/tools-register` | `stscript` |
| 其他，例如在控制台里输入的代码 | 页面（`page`） |

在脚本的 iframe 里创建的工具会随 iframe 一起消失：脚本被卸载（例如切换到另一个聊天）之后，它注册的工具会自动撤销。扩展注册的工具留到页面刷新或主动调用 `unregisterFunctionTool`。

## 返回值

`action` 的返回值就是工具的结果（`src/core/agent/tools.ts`）：

- 字符串原样作为结果。
- 其他值用 `JSON.stringify` 转成文本，`undefined` 记为 `null`。
- 要返回图片，返回内容块数组：`[{ type: 'text', text }, { type: 'image_url', image_url: { url } }]`。`data:` 形式的图片会先缩小到最长边不超过 1568 像素，存到服务器上，聊天里只保留链接。
- `action` 抛出异常时，这次调用标记为失败，模型收到 `Error: ` 加上异常的消息。

返回给模型的错误说明要写清楚原因和下一步该怎么做。Lyra 的工具把可以预见的失败写成以 `Failed: ` 开头的普通结果，只让意外情况抛出。

## 结果怎样保存

一步里的工具调用全部结束后，myTavern 在聊天里追加一条系统消息来保存它们，格式和 SillyTavern 相同：`extra.tool_invocations` 是一个数组，每项有 `id`、`name`、`parameters`（JSON 字符串）、`result`、可选的 `images` 和布尔值 `error`。随后发出 `TOOL_CALLS_PERFORMED` 和 `TOOL_CALLS_RENDERED` 两个事件，参数是这个数组。

同一条消息的 `extra.mytavern.audit` 保存 myTavern 自己的完整调用记录：参数、结果、状态（`completed`、`failed` 或 `cancelled`）、调用期间改动了什么（`changes`），以及向用户请求过哪些权限、是否得到允许（`access`）。

## 什么时候提供、怎样执行

工具只在普通生成里提供，代写用户输入、静默生成和续写时不提供。「智能体」面板的「工具调用方式」为关闭，或者连接的提示词后处理会去掉工具时，也不提供。`ctx.isToolCallingSupported()` 和 `ctx.canPerformToolCalls(type)` 返回当前是否满足这些条件。用户还可以在面板的「可用工具」里逐个关掉工具，这个开关在工具撤销后清除。

接口不支持原生工具调用时，myTavern 改用文本协议：把工具说明写进提示词，让模型输出 `<tool_call>` 块。对工具的作者来说两种方式没有区别。

模型在一步里发出多个调用时，myTavern 按书写顺序执行。连续的只读调用（`readOnly` 为真，或者函数对这次的参数返回真）同时运行，其余的一个接一个运行，结果按调用的书写顺序交还给模型。只读的意思是这次调用不写入任何东西，也不运行需要用户撤销的操作。

一次生成最多向模型请求的次数由「工具调用递归上限」决定，默认 6，可以设为无限制。到达上限时，最后一步不再提供工具。循环的实现在 `src/core/agent/loop.ts`。

## 权限

工具不需要声明自己要访问什么。权限在工具调用运行期间、在它实际去访问资源的那一刻判定：通过上下文对象和酒馆助手的函数读写角色卡、世界书和预设，执行斜杠命令，使用下面的文件、命令、标签页和预览接口，以及脚本自己向 myTavern 服务器发出的 `fetch` 请求，都会被检查并记到工具所属的应用名下。应用没有得到允许的访问会在输入框上方询问用户；用户拒绝时，对应的调用以一个错误结束，错误消息是写给模型看的，其中带有用户填写的原因。工具调用之外的代码不受这套检查影响。

一次访问由资源和访问方式组成（`src/core/agent/permissions.ts`）：

| 资源 `kind` | `name` | 访问方式 |
|---|---|---|
| `world` | 世界书名 | `read`、`write` |
| `preset` | 预设名 | `read`、`write` |
| `character` | 角色卡的头像文件名；空字符串表示新建角色卡 | `read`、`write`，以及在标签页里试玩的 `run` |
| `command` | 斜杠命令名 | `run` |
| `messages` | 空 | 删除聊天消息的 `delete` |
| `files` | 文件夹的路径 | `read`、`write` |
| `shell` | 空 | `run` |
| `web` | 站点的主机名；空字符串表示搜索 | `read` |
| `plugin` | 服务器插件的 id | `run` |

`write` 包含 `read`。对角色卡、世界书和预设的写入在询问时会显示改动清单，用户可以只应用其中一部分，这时保存下来的只有被应用的部分，调用结果的末尾会附上一段说明，告诉模型哪些没有应用。

`action` 里通常不需要处理权限：直接调用接口，被拒绝时让错误抛出即可。需要提前知道时，可以用 `ctx.permissions`：

| 方法 | 作用 |
|---|---|
| `permissions.has(target, access)` | 正在运行的工具调用所属的应用是否已经可以不经询问进行这次访问 |
| `permissions.app()` | 正在运行的工具调用所属的应用，没有工具调用在运行时为 `null` |
| `permissions.describe(target, access)` | 这次访问的文字描述，`model` 给模型看，`user` 给用户看 |
| `permissions.setPolicy(policy)` | 为自己的应用设置策略，返回值的 `remove()` 用来取消 |

策略让应用在 myTavern 的询问之外加上自己的规则。应用的工具每次访问资源时，策略函数先被调用，它可以直接允许、拒绝，或者用 `request.ask(choices)` 在同一个面板里向用户提出自己的选项。策略不能越过用户：策略允许而用户还没有允许应用的访问，仍然会询问用户。

```js
const policy = ctx.permissions.setPolicy(async request => {
  // request: { app, tool: { name, args }, target, access, detail, changes, granted, description, ask, deny }
  if (request.access === 'read') return { allow: true };
  const answer = await request.ask([{ id: 'yes', label: 'Yes' }]);
  if (answer.choice === null) return request.deny(answer.reason);
  // with a change list, apply the parts the user left checked
  return { allow: true, ...(request.changes ? { approved: answer.approved } : {}) };
});
// policy.remove() takes it away
```

Lyra 的权限模式和规则就是用策略实现的（`examples/lyra/src/permissions.ts`、`rules.ts`）。面向用户的说明见[权限](/agent/permissions)。

## 让改动可以撤销

工具调用期间，通过 myTavern 自己的接口对角色卡、世界书和预设所做的写入会自动记录在这次调用上，聊天变量的变化也会记录。用户重新生成、切换候选回复、删除消息或建立分支时，myTavern 可以把这些改动撤销（`src/core/agent/changes.ts`、`src/web/st/changes.ts`）。用户看到的行为见[撤销改动](/agent/undo)。

要让改动可以撤销，写入要走这些接口：上下文对象的 `saveWorldInfo`、预设管理器的 `savePreset`、`writeExtensionField`，或者酒馆助手里对应的函数。脚本自己用 `fetch` 直接向服务器写入的内容会经过权限检查，但不会被记录。更换角色卡图片、删除角色卡和重命名角色卡会被记下来，但不能自动撤销。电脑上的文件和命令造成的变化也不在记录之内；Lyra 为文件另做了一套检查点（`examples/lyra/src/rewind.ts`），可以参考。

脚本在工具调用之外做的改动，可以用两个 myTavern 特有的函数纳入同一套机制：

| 函数 | 作用 |
|---|---|
| `ctx.recordChanges(messageId, run)` | 运行 `run`，把它对聊天变量、角色卡、世界书和预设的改动记录在指定的消息上，之后和这条消息的工具改动一样可以撤销 |
| `ctx.rollbackChanges(messageIds, { ask, swipes, action })` | 撤销这些消息上记录的改动。`ask` 默认为真，按用户的设置决定是否询问；用户取消时返回 `false` |

## 文件、命令、标签页和预览

下面这些接口在上下文对象上，都是 myTavern 特有的。为了在旧版本或 SillyTavern 里也能运行，使用前先判断它们是否存在。

`ctx.files` 按绝对路径读写这台电脑上的文件（`src/web/st/files.ts`），方法有 `folders`、`storage`、`stat`、`read`、`dataUrl`、`list`、`glob`、`grep`、`git`、`write`、`writeMany`、`remove`、`move` 和 `copy`。`files.storage(name)` 返回这个工具自己的文件夹，跨聊天保留；`files.folders()` 返回当前聊天的工作目录 `cwd`、附加目录 `dirs` 和临时文件夹 `scratch`。工具自己的文件夹和聊天的临时文件夹读写时不询问；聊天的工作目录和附加目录由用户打开，工具读写其中的文件不需要用户另外授权，应用的策略仍然可以先询问；其他位置按文件夹询问，并且只能在工具调用里访问。除了工具自己的文件夹，其他位置都需要服务器配置里的 `allowShell`。

`ctx.shell(command, { timeout })` 运行一条命令，返回 `{ shell, code, stdout, stderr, timedOut, aborted, ms, cwd }`（`src/web/st/shell.ts`）。它只能在工具调用里使用，需要 `allowShell`，每条命令按 `shell` 资源询问。命令从聊天的工作目录开始，没有工作目录时从临时文件夹开始，`cd` 会带到下一条命令。`ctx.tasks` 的 `start`、`list` 和 `stop` 用来管理后台命令，`start` 的 `notify` 是命令结束时发给聊天的文字。

`ctx.tab.open({ avatar, preset, connection, worldbooks, restart })` 打开或复用一个用来试玩角色的浏览器标签页，返回 `{ window, fresh }`（`src/web/st/tab.ts`）。它按 `character` 资源的 `run` 询问。标签页的 `window.__mytavernTab` 上有 `start`、`preview` 和 `send` 三个方法（`src/web/st/tab-api.ts`）；`tab.window()`、`tab.options()` 和 `tab.close()` 用来查询和关闭它。

`ctx.preview` 控制工作台里的预览页（`src/web/st/preview.ts`）。`preview.open(target, { reload })` 显示一个文件夹、一个 HTML 文件、本机的一个端口或一个本机地址；`preview.run(code, timeout)` 在页面里运行代码，返回 `{ printed, value, error }`；`preview.take()` 取出上次以来页面的日志、异常和加载失败；`preview.screenshot(options)` 让服务器的无界面浏览器截图，图片存在聊天的临时文件夹里。用户看到的预览见[预览](/agent/previews)。

`ctx.runSubagent({ system, prompt, exclude, maxSteps, onCall })` 在当前工具调用里运行一个子智能体：一段只有 `system` 和 `prompt` 的全新对话，可以使用聊天里除 `exclude` 以外的工具。它返回 `{ text, steps, usage, stopped }`。子智能体的调用使用同样的权限，它的改动记录在外层的调用上，子智能体里不能再启动子智能体。

## 结果的大小

myTavern 不会截断工具的结果：返回多少，就有多少存进聊天记录并发给模型。控制大小是工具自己的事。`ctx.shell` 是一个例外，它的标准输出和错误输出各保留最多 30000 个字符，超出时保留开头和结尾。

Lyra 的做法可以直接照搬（`examples/lyra/src/limits.ts`）：每个工具自己分页或限制输出，另外有一层兜底，结果超过 20000 个字符时，把完整内容写进聊天临时文件夹的 `tool-results/`，只把开头的一段和文件路径返回给模型，模型需要时再分段读取。

## 完整示例

下面是一个可以放进角色卡的酒馆助手脚本。它注册两个工具：一个只读工具列出世界书的条目，一个写入工具开关某个条目。读取和写入都经过上下文对象的函数，所以权限询问、改动清单和撤销都自动生效。

```js
$(() => {
  const ctx = SillyTavern.getContext();

  const tools = [
    {
      name: 'ListEntries',
      description: 'Lists the entries of a worldbook: uid, title, and whether each is enabled.',
      parameters: {
        type: 'object',
        properties: {
          book: { type: 'string', description: 'The name of the worldbook' },
        },
        required: ['book'],
      },
      readOnly: true,
      formatMessage: args => `ListEntries ${args.book ?? ''}`,
      action: async ({ book }) => {
        // asks the user to allow reading the book when the app may not yet; a denial throws
        const data = await ctx.loadWorldInfo(book);
        if (!data) return `Failed: there is no worldbook named ${book}`;
        const lines = Object.values(data.entries ?? {})
          .map(e => `${e.uid}: ${e.comment || '(untitled)'}${e.disable ? ' (disabled)' : ''}`);
        return lines.length ? lines.join('\n') : '(the worldbook has no entries)';
      },
    },
    {
      name: 'SetEntryEnabled',
      description: 'Switches one entry of a worldbook on or off. Get the uid from ListEntries first.',
      parameters: {
        type: 'object',
        properties: {
          book: { type: 'string', description: 'The name of the worldbook' },
          uid: { type: 'integer', description: 'The uid of the entry' },
          enabled: { type: 'boolean', description: 'true to switch it on, false to switch it off' },
        },
        required: ['book', 'uid', 'enabled'],
      },
      formatMessage: args => `SetEntryEnabled ${args.book ?? ''} #${args.uid ?? ''}`,
      action: async ({ book, uid, enabled }) => {
        const data = await ctx.loadWorldInfo(book);
        if (!data) return `Failed: there is no worldbook named ${book}`;
        // the loaded book is shared with the page: change a copy
        const next = structuredClone(data);
        const entry = next.entries?.[uid];
        if (!entry) return `Failed: ${book} has no entry with the uid ${uid}`;
        entry.disable = !enabled;
        // shown to the user as a change list when it has to be asked about, and recorded for undo
        await ctx.saveWorldInfo(book, next);
        return `Entry ${uid} of ${book} is now ${enabled ? 'enabled' : 'disabled'}`;
      },
    },
  ];

  for (const tool of tools) ctx.registerFunctionTool(tool);
  // the tools go with the script
  window.addEventListener('pagehide', () => {
    for (const tool of tools) ctx.unregisterFunctionTool(tool.name);
  });
});
```

注册之后，两个工具出现在「智能体」面板的「可用工具」里，归在这张角色卡名下。

## 和 SillyTavern 的兼容

SillyTavern 的函数工具接口在 myTavern 里都可以使用，为 SillyTavern 写的函数工具可以照原样注册：

- 上下文对象上的 `registerFunctionTool`、`unregisterFunctionTool`、`isToolCallingSupported`、`canPerformToolCalls` 和 `ToolManager`。
- 模块 `scripts/tool-calling.js` 导出的 `ToolManager`，包括 `tools`、`invokeFunctionTool`、`formatToolCallMessage`、`isStealthTool`、`getDisplayName` 和 `registerFunctionToolsOpenAI`。
- STscript 命令 `/tools-register`、`/tools-unregister`、`/tools-list` 和 `/tools-invoke`。
- 事件 `TOOL_CALLS_PERFORMED` 和 `TOOL_CALLS_RENDERED`，以及消息上的 `extra.tool_invocations`。

`readOnly` 字段、传给 `action` 的 `host` 参数、内容块形式的返回值，以及 `permissions`、`files`、`shell`、`tasks`、`tab`、`preview`、`runSubagent`、`recordChanges` 和 `rollbackChanges` 是 myTavern 特有的，在 SillyTavern 里不存在。其他兼容性说明见[兼容性](/dev/compatibility)。
