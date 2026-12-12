# 权限重构：myTavern 只做底层机制，策略归应用

myTavern 像操作系统：认出是哪个应用在做事，按应用保存授权，在入口处强制检查，弹出可信的同意框。权限模式、规则、「本聊天总是允许」、计划模式、回退、后台命令结束时发给模型的通知，都是应用（Lyra）自己的策略，在她的脚本里实现。

## 平台

### 应用（主体）

- 工具调用期间的访问，算在注册这个工具的应用名下。
- 注册工具时，平台按 `action` 函数所在的 iframe 认出应用：
  - 角色卡的酒馆助手脚本：应用是这张卡，id 为 `character:<头像文件>`，名字是卡名；
  - 预设的脚本：`preset:<预设名>`；
  - 全局脚本：`script:<脚本 id>`，名字是脚本名；
  - 扩展：按注册时调用栈里的扩展文件夹，`extension:<文件夹>`；
  - `/tools-register`：`stscript`；
  - 其余（页面里直接注册）：`page`。
- 子代理的调用算在运行它的那个工具的应用名下。

### 能力和授权

- 能力 = 资源 × 动作，沿用 `PermissionTarget` × `PermissionAccess`。
- 授权按应用保存在设置的 `appPermissions` 里：`{ [应用 id]: { name, grants } }`，可以随时撤销。
- 名字可以是 `*`，表示这一类的全部（所有世界书、任何网站、任意文件夹）；`kind: '*'` 加 `access: '*'` 是完全信任。
- 「允许（本次回复）」只在这次回复里有效，不保存。

### 强制

- 平台的入口照旧检查：`api.ts` 的读写、发给服务器的请求、`files` / `shell` / `tasks` / `preview`。
- 不在工具调用里：用户自己的操作，不检查（命令仍只能由工具调用运行）。
- 聊天打开的文件夹（工作目录、附加目录）：打开即同意，这个聊天的工具可以读写，不再要平台授权；工具自己的文件夹（草稿、存储）也一样。
- 其余访问没有授权时，平台弹同意框：允许（本次回复）/ 总是允许这个应用（这一个，或这一类全部）/ 拒绝并告诉 AI 原因。
- 应用的策略不能越过平台：策略允许、平台没有授权时，仍然弹同意框。

### 应用的策略

- 应用用 `getContext().permissions.setPolicy(fn)` 登记策略，平台按函数所在的 iframe 认出是哪个应用。
- 平台在每次检查时先问这个应用的策略（只问工具属于它的调用），传入：访问的目标和动作、详情（命令、路径）、改动清单、工具调用、平台是否已授权（`granted`），以及 `ask(choices)`。
- 策略返回允许或拒绝（附给模型的话）；也可以调用 `ask`，在输入框上方的面板里问用户，选项由应用给。平台还没授权时，这个面板同时是同意框：平台的选项在前，应用的选项在后，选应用的选项等于允许一次。
- 没有策略的应用：平台授权就是全部。

### 给应用的接口

- `permissions.setPolicy(fn)`
- `permissions.has(target, access)`：正在运行的工具所属应用有没有这个授权。
- `permissions.describe(target, access)`：给模型看的说法。
- `tasks.start(command, { description, notify })`：`notify` 是命令结束时以用户消息发给聊天的文字，`{status}` `{code}` `{output}` `{id}` `{summary}` 会被替换；没有就不发。投递照旧由平台做：回复进行中就排队，聊天空闲就开始回复，没有页面开着这个聊天就等下次打开，在服务器上运行的聊天由服务器唤醒。

## 移给 Lyra

- 模式：default（每次改动给用户看）、acceptEdits（自动接受资源和工作区文件的改动）、plan（只读，`ExitPlanMode` 提交计划）、bypassPermissions。保存在她的存储文件夹的 `settings.json`。切换：输入框旁的脚本按钮、Shift+Tab、`/mode`。
- 规则：`Bash(npm test:*)`、`Edit(src/**)` 这类，用户的和每个文件夹的，存在同一个 `settings.json`；`/permissions` 查看和删除。
- 本聊天总是允许：存在聊天的元数据里。
- 计划模式的提醒和 `ExitPlanMode`。
- 回退：她的文件工具改动之前留副本，`/rewind` 选一条用户消息，回退代码、对话或两者。
- 后台命令结束的 `<task-notification>`：她启动命令时把文字交给 `tasks.start` 的 `notify`。

## 删除

- 设置 `permissionMode`、`permissionRules`、`folderRules`，聊天元数据 `mytavern_permissions`。
- `st/plan-mode.ts`、`st/rules.ts`、`ui/rules.tsx`、`st/rewind.ts`、消息上的回退按钮、`core/agent/rules.ts`、`core/agent/file-changes.ts`（规则和回退的逻辑搬进 Lyra）。
- 工具调用记录里的 `files`。

## 进度（2026-12-01）

已完成，单元测试和全部浏览器测试通过。与上面的计划不同的地方：

- 改动清单上的「允许」只针对这一次写入，同一次回复里的下一次写入仍会列出清单（和以前一样），读取在本次回复内不再询问。其他询问的「允许」在本次回复内有效。
- 聊天的文件夹在工具调用以外也可以由脚本修改，Lyra 回退文件要用到；别处的文件仍只能由工具调用读写。
- 回退去掉了消息上的「回退到这里」按钮，改为 Lyra 的 `/rewind`（同 Claude Code）：先选一条自己的消息，再选回退什么。记录存在聊天元数据 `lyra_checkpoints` 里，副本仍在聊天临时文件夹的 `checkpoints/`。
- Lyra 的模式显示在输入栏里发送按钮的左边（她的脚本插入），点它或在输入框里按 Shift+Tab 切换；没有用酒馆助手的脚本按钮，因为按钮会写回角色卡。
- `/permissions` 是 Lyra 的窗口：模式、规则、本聊天允许的事。
- 旧设置 `permissionMode`、`permissionRules`、`folderRules` 在启动时删除，不迁移；原来是「跳过权限」的，现在 Lyra 从默认模式开始，myTavern 第一次需要时询问。
