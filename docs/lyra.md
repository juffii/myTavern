# 写卡助手 Lyra

Lyra 是 myTavern 内置的一张角色卡（源码在 `examples/lyra/`），也是 myTavern 工具机制的完整示例：卡内的酒馆助手脚本注册了一套工具，让 AI 在聊天中写角色卡、改预设、排查问题、解答 myTavern 的用法。Lyra 用作者所写的语言回复。

## 内置与更新

`npm run build` 会一并构建 Lyra（`dist/builtin/Lyra.json`），服务器启动时把角色卡、世界书和预设装进库里，像 SillyTavern 的 Seraphina 一样开箱即有。`data/builtin.json` 记录装过的版本：

- Lyra 有新版本时（更新代码并重新构建后），启动时自动覆盖为新版。**对 Lyra 卡、世界书、预设的修改会被覆盖**，想改请先复制一份再改。
- 删掉 Lyra 角色卡后，不会再自动装回来。想重新安装，删掉 `data/builtin.json` 里的 `Lyra` 一项并重启，或用下面的 `--install`。

## 手动构建与安装

```bash
npx tsx examples/lyra/build.ts            # 输出 examples/lyra/dist/Lyra.json 和 Lyra-preset.json
npx tsx examples/lyra/build.ts --install  # 同时写入 myTavern 的库（data/library），然后刷新页面
```

`Lyra.json` 是带有世界书（知识库）和工具脚本的角色卡，`Lyra-preset.json` 是配套预设。也可以手动导入这两个文件，导入角色卡时一并导入嵌入的世界书。

## 使用前

- 与 Lyra 对话时使用「Lyra」预设，并关闭其他卡的全局世界书，以免混进 Lyra 的 prompt。回去玩卡时换回自己的预设。
- 打开这张卡时允许运行它的脚本：Lyra 的工具由脚本提供，只在与 Lyra 的聊天中存在。
- 工具调用递归上限设为 30 以上或无限（AI 回复配置或智能体面板）：写一张卡往往需要几十次工具调用。
- 要使用 `shell` 工具，在 `config.json` 里设置 `"allowShell": true` 并重启。

Lyra 会请求的权限：读写角色卡、世界书、预设，执行斜杠命令，试玩角色卡，以及每条本机命令。见 [工具与权限](agent.md#权限)。

## 工具

| 工具 | 作用 |
|---|---|
| `list_files`、`read_file`、`search` | 以文件树的形式浏览角色卡、世界书、预设和工作区 |
| `write_file`、`edit_file`、`move_file`、`delete_file` | 修改文件，保存时自动检查 |
| `check`、`try_run` | 静态检查整张卡；单独运行一个正则、EJS 条目或 MVU schema |
| `preview_prompt`、`playtest` | 在 [试玩沙盒](agent.md#试玩沙盒) 里预览下一轮的 prompt，或真实试玩一轮 |
| `read_chat` | 读取作者自己玩过的聊天 |
| `run_command` | 执行斜杠命令 |
| `shell` | 在工作区运行本机命令，可配合 [mt-eval](agent.md#mt-eval) |
| `todo` | 多轮长任务的进度清单 |

文件树里的角色卡、世界书条目、正则、脚本和预设提示词都是「`---` 设置块 + 正文」的文本文件，设置使用酒馆助手的对象结构（`strategy`、`position`、`recursion`、`find_regex`、`source`、`destination` 等），只写与默认值不同的项。完整格式见知识库条目「Tools/File format.md」。

## 源码结构

```
examples/lyra/
  build.ts                   构建与安装
  characters/Lyra/           角色卡：character.yaml、creator_notes.txt
  presets/Lyra/              预设：各提示词 .txt、parameters.yaml、_order.txt
  worldbooks/Lyra/           知识库：每类一个文件夹，每个条目一个 .txt
  src/                       工具脚本（打包进角色卡）
    tools.ts                 文件工具、check / try_run、todo
    store.ts                 文件树与读写
    format.ts                文件格式与设置块的转换
    checks.ts                检查与 try_run
    play.ts                  preview_prompt、playtest、read_chat、run_command
    shell.ts                 shell 工具
```

文件夹里的 `_order.txt` 固定文件顺序（每行一个文件名；世界书里也可以写子文件夹名），世界书的子文件夹就是条目的文件夹。每个知识库条目以一行 `Purpose: …` 开头，构建时由这些行和 `_index.txt` 生成知识库的索引条目。知识库提供准确的技术事实，设计和写作部分只给思路和取舍，不给定额、模板或具体卡的案例。
