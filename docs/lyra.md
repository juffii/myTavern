# 助手 Lyra

Lyra 是 myTavern 内置的助手，本身是一张角色卡（源码在 `examples/lyra/`），也是 myTavern 工具机制的完整示例：卡内的酒馆助手脚本注册了一套工具，让 AI 在聊天中解答 myTavern 的用法、排查问题、帮忙设置，以及编写和修改角色、世界书和预设。她的世界书是 myTavern 的文档（文档）。Lyra 用用户所写的语言回复。

与在 ST 里一样，角色卡脚本由酒馆助手运行：先在「管理扩展」里安装酒馆助手（见 [扩展](extensions.md#酒馆助手与提示词模板)），否则 Lyra 没有工具。

## 内置与更新

`npm run build` 会一并构建 Lyra（`dist/builtin/Lyra.json`），服务器启动时把角色卡、世界书和预设装进库里，像 SillyTavern 的 Seraphina 一样开箱即有。`data/builtin.json` 记录装过的版本：

- Lyra 有新版本时（更新代码并重新构建后），启动时自动覆盖为新版。**对 Lyra 角色卡、世界书、预设的修改会被覆盖**，想改请先复制一份再改。
- 删掉 Lyra 角色卡后，不会再自动装回来。想重新安装，删掉 `data/builtin.json` 里的 `Lyra` 一项并重启，或用下面的 `--install`。

## 手动构建与安装

```bash
npx tsx examples/lyra/build.ts            # 输出 examples/lyra/dist/Lyra.json 和 Lyra-preset.json
npx tsx examples/lyra/build.ts --install  # 同时写入 myTavern 的库（data/library），然后刷新页面
```

`Lyra.json` 是带有世界书（文档）和工具脚本的角色卡，`Lyra-preset.json` 是配套预设。也可以手动导入这两个文件，导入角色卡时一并导入嵌入的世界书。

## 使用前

- 与 Lyra 对话时使用「Lyra」预设，并关闭其他角色的全局世界书，以免混进 Lyra 的 prompt。回去玩其他角色时换回自己的预设。
- 打开这个角色时允许运行它的脚本：Lyra 的工具由脚本提供，只在与 Lyra 的聊天中存在。
- 工具调用递归上限设为 30 以上或无限（AI 回复配置或智能体面板）：一项任务往往需要几十次工具调用。
- 要让 Lyra 在本机运行命令和脚本（批量处理文件、给界面截图），在 `config.json` 里设置 `"allowShell": true` 并重启。试玩角色卡不需要它。
- 在浏览器里允许 myTavern 站点的弹出式窗口：Lyra 在自己的标签页里试玩角色卡，不允许的话每次打开都要你点一下提示。

Lyra 会请求的权限：读写角色卡、世界书、预设，试玩角色卡，执行斜杠命令，搜索网络和读取网站，以及每条本机命令。见 [工具与权限](agent.md#权限)。联网搜索的服务在智能体面板里选，见 [网络搜索](agent.md#网络搜索)。

## 工具

| 工具 | 作用 |
|---|---|
| `Read`、`Glob`、`Grep` | 以文件树的形式读取、列出、搜索角色卡、世界书、预设、聊天和工作区；`Read` 每行带行号（同 `cat -n`），可按行或按字符读取一部分；`Glob` 按模式列文件；`Grep` 用正则搜索内容，可只列文件、计数或显示上下文行，超长行（打包脚本）按命中位置截取 |
| `Write`、`Edit`、`Move`、`Delete` | 修改文件，保存后自动检查并在结果里返回问题；读过文件的任意一段即可修改；`Edit` 返回改动处附近带行号的几行，不用重读即可核对 |
| `Export`、`Import` | 把角色卡、世界书或预设导出为工作区里的真实文件（`workspace/tree/`），让命令和脚本批量处理，再经同样的保存与检查导回 |
| `Eval` | 在 Lyra 的 [标签页](agent.md#工具的标签页) 里运行 JavaScript：查看下一轮的 prompt 和条目激活原因、真实玩几轮、检查脚本、正则、模板和界面的效果。标签页在两次调用之间保持打开，可以一轮一轮地玩，你也可以切过去看；试玩的聊天照常保存 |
| `Bash` | 在工作区运行本机命令，需要开启 `allowShell`；截图用 [mt-eval](agent.md#mt-eval) |
| `SlashCommand` | 执行斜杠命令 |
| `Agent` | 交给子代理完成一项独立任务（探查大型角色卡、按规格写一部分、换个视角审查或试玩），只带回报告；完整记录存在 `workspace/agents/` |
| `WebSearch`、`WebFetch` | 搜索网络；读取网页（正文转为 Markdown，图片直接给 AI 看） |
| `TodoWrite` | 多轮长任务的进度清单 |

工具名和参数名与 Claude Code 的同名工具一致（`file_path`、`old_string`、`new_string`、`output_mode` 等）。同一步里的只读调用（`Read`、`Glob`、`Grep`、`WebSearch`、`WebFetch`）同时运行，见 [注册工具](agent.md#注册工具)。

文件树里的 `chats/<角色>/` 是只读的：每个聊天是 `<聊天>.txt`（全部消息）和 `<聊天>.variables.yaml`（聊天变量和最后一条带变量的消息的变量），读取时需要读取该角色卡的权限。

文件工具每次改动前都自动保留原文，存在 `workspace/.lyra/history/<文件树路径>/` 下，每个版本一个按时间和工具命名的文件（每个文件最近 20 版，总共 200 MB）；用 `Glob`、`Read` 查看，用 `Write` 写回即可恢复。

工具说明写每个工具做什么、怎么调用；文档的 Lyra/ 页面写文件格式、保存时的检查、标签页的接口与实例和 mt-eval 的用法，两边不重复。

## 文档

文档（世界书 `Lyra`）是 myTavern 的说明，按功能分页，只写事实：myTavern 怎么做、设置在哪里、各项是什么意思。每页以一段说明开头，正文写成段落；列表只用于真正并列的项，查阅用的设置和字段用表格，接口用代码块。

| 文件夹 | 内容 |
|---|---|
| Getting started | 安装、启动与更新，与 SillyTavern 的关系，界面，常见问题 |
| Usage | 连接、角色与用户角色、群聊、作者注释、聊天、Data Bank、提示词组装、预设、宏、世界书、工具与权限、设置 |
| Extensions | 扩展管理、正则、快速回复、提示词模板、酒馆助手（脚本、前端界面、API）、角色表情、向量存储、图像生成、上下文管理 |
| Scripting | STscript 与斜杠命令、注册 AI 工具、编写扩展、服务器插件 |
| Administration | `config.json`、远程访问、数据目录与备份 |
| Lyra | Lyra 自己：设置与更新、文件格式、检查与试玩、shell 与工作区 |

常驻的索引条目列出每页及其内容，Lyra 按需用 `Read` 读取。

## 工作副本

`Export` 把一张角色卡（连同绑定的世界书）、一本世界书或一个预设导出到 `workspace/tree/`，文件与 `Read` 看到的一样；`Import` 只写回副本里改过或新增的文件，世界书一次保存。导出后在 myTavern 里又被改过的文件算冲突，不写回；副本里删掉的文件只有加 `delete: true` 才在 myTavern 里删除；`dry_run` 只列出将要做的改动。在副本里新写的文件也能导入，比如用脚本生成一批条目，或从 `character.yaml` 新建一张角色卡。

文件名不能用的字符（`< > : " | ? * \`）在副本里写成全角（`D1|` → `D1｜`），导出结果只用一句话说明有多少个，对照表在 `workspace/.lyra/tree.json`，导入时映射回原名。放进这种文件夹的新文件导入到文件夹的原名下；新文件夹和新文件自己的名字照写的用。导入结果逐个列出新建文件在 myTavern 里的路径。

工作区根目录的 `package.json` 不写模块类型，Node 按语法判断，用 `require` 和 `import` 的脚本都能直接运行。

## 记忆

`workspace/memory/` 是 Lyra 跨聊天的记忆：每条记忆一个文件，`MEMORY.md` 是索引。打开与 Lyra 的聊天时，索引注入在聊天记录之前，聊天进行中保持不变（不破坏提示词缓存），新内容在下一个聊天里出现。可以直接让 Lyra 记住或忘掉某件事，也可以自己编辑这些文件。

## 文件格式

文件树里的角色卡、世界书条目、正则、脚本和预设提示词都是「`---` 设置块 + 正文」的文本文件，设置使用酒馆助手的对象结构（`strategy`、`position`、`recursion`、`find_regex`、`source`、`destination` 等），只写与默认值不同的项。完整格式见文档条目「Lyra/File format.md」。

## 源码结构

```
examples/lyra/
  build.ts                   构建与安装
  characters/Lyra/           角色卡：character.yaml、creator_notes.txt
  presets/Lyra/              预设：各提示词 .txt、parameters.yaml、_order.txt
  worldbooks/Lyra/           文档：按功能分文件夹（可嵌套），每页一个 .md
  src/                       工具脚本（打包进角色卡）
    tools.ts                 文件工具（Read、Write、Edit、Delete、Move、Glob、Grep、Export、Import）、TodoWrite、记忆索引
    history.ts               文件的历史版本
    copies.ts                工作副本的路径与导入计划
    find.ts                  Grep 的匹配与截取
    reads.ts                 「读过才能改」的记录（每个对话各一份）
    agent.ts                 Agent（子代理）
    web.ts                   WebSearch、WebFetch
    store.ts                 文件树与读写（含只读的 chats/）
    format.ts                文件格式与设置块的转换
    checks.ts                保存后的检查
    slash.ts                 SlashCommand
    shell.ts                 Bash
    eval.ts                  Eval（在标签页里运行代码）
```

文件夹里的 `_order.txt` 固定文件顺序（每行一个文件名；世界书里也可以写子文件夹名），世界书的子文件夹就是条目的文件夹。每个文档页以一行 `Purpose: …` 开头，构建时由这些行和 `_index.txt` 生成文档的索引条目；索引每次请求都会发送，所以这一行只简短列出条目的内容，且不能含宏或 EJS 标签。
