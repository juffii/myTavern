# 使用 SillyTavern 的数据

myTavern 独立运行，不需要安装 SillyTavern。同一台电脑上装有 SillyTavern 时，它的角色卡、世界书和预设会直接显示在 myTavern 里，不用导入，SillyTavern 的文件也不会被改动。本页说明 myTavern 怎样找到 SillyTavern 的文件夹、哪些数据会显示出来、修改它们时发生什么、哪些数据只属于 myTavern，以及没有 SillyTavern 时怎样手动导入文件。

## 找到 SillyTavern 的文件夹

myTavern 要找的是 SillyTavern 的用户数据文件夹，也就是里面有 `characters`、`worlds`、`OpenAI Settings` 这些子文件夹的那一层，一般是 `SillyTavern/data/default-user`，不是 SillyTavern 的安装根目录。

服务启动时按下面的顺序确定这个文件夹，用第一个有值的：

1. 环境变量 `ST_DATA_DIR`。
2. `config.json` 里的 `stDataDir`。
3. 自动探测。依次检查 `D:/sillytavern/SillyTavern/data/default-user`、`D:/SillyTavern/data/default-user`、`C:/SillyTavern/data/default-user`，以及和 myTavern 文件夹并排放着的 `SillyTavern/data/default-user`，采用第一个含有 `characters` 子文件夹的。

第一次启动时，探测到的路径会写进 `config.json` 的 `stDataDir`，以后一直用它。SillyTavern 装在别的位置时，自己在 `config.json` 里填上路径，然后重启 myTavern：

```json
{
  "stDataDir": "D:/SillyTavern/data/default-user"
}
```

路径里用正斜杠。找到之后，启动窗口里会多出一行，末尾是所用的路径：

```text
SillyTavern characters, world books and presets (read-only): D:\SillyTavern\data\default-user
```

没有这一行，说明没有找到。填了路径但那个文件夹里没有 `characters` 子文件夹时，myTavern 不会报错，只是当作没有 SillyTavern 来运行。

## 只读显示的数据

找到文件夹后，这三类数据会和 myTavern 自己的数据出现在同一个列表里：

| 数据 | SillyTavern 里的位置 |
|---|---|
| 角色卡 | `characters` 里的 PNG 文件 |
| 世界书 | `worlds` 里的 JSON 文件 |
| 预设 | `OpenAI Settings` 里的 JSON 文件 |

它们是直接从 SillyTavern 的文件夹里读的，没有复制。在 SillyTavern 里新增或修改了角色卡，刷新 myTavern 的页面就能看到。角色的表情图片也是这样读取的。

myTavern 从不往 SillyTavern 的文件夹里写任何东西，所以两边可以同时运行。

## 修改、删除和改名

对这些数据的改动都落在 myTavern 自己的库里，也就是 `data/default-user` 文件夹。

修改时，myTavern 在自己的库里保存一份同名的副本，改动写在副本上。同名的数据两边都有时，myTavern 显示自己库里的那一份。所以一张角色卡在 myTavern 里改过之后，两边就各有各的版本：SillyTavern 里还是原样，之后在 SillyTavern 里对它做的修改也不会再反映到 myTavern。

删除时，myTavern 删掉自己库里的副本（如果有），并把 SillyTavern 的那个文件记为隐藏，让它不再出现在列表里；SillyTavern 的文件本身还在。隐藏的名单保存在 `data/default-user/hidden.json`，想让某一项重新出现，停止服务后从这个文件里删掉它的名字再启动即可。

改名时，myTavern 在自己的库里用新名字保存一份，并隐藏 SillyTavern 里原来的那一项。给角色改名时，它在 myTavern 里的聊天记录会跟着过去。

## 属于 myTavern 自己的数据

除了上面三类，其余数据都只属于 myTavern，保存在 `data` 文件夹里，和 SillyTavern 互不相通：

- 聊天记录，包括和 SillyTavern 角色的聊天。SillyTavern 里已有的聊天不会显示在 myTavern 里，在 myTavern 里的聊天也不会出现在 SillyTavern 里。
- 群组和群组聊天。
- 用户角色及其头像、背景图片、快速回复、主题。
- 设置和 API 密钥。myTavern 启动时不读取 SillyTavern 的 `settings.json` 和 `secrets.json`，连接、预设选择、世界书设置和全局正则都从默认值开始。需要时可以在「用户设置」里点「从 SillyTavern 重新导入」，把连接配置和 API 密钥、用户角色、世界书设置和所选预设带过来，见下一节。
- 扩展。myTavern 的第三方扩展装在自己的文件夹里，需要在 myTavern 里另行安装，见[安装扩展](/extensions/installing)。

各类数据在 `data` 文件夹里的具体位置见[数据与备份](/admin/data-and-backups)。

## 从 SillyTavern 重新导入设置和密钥

配置了 SillyTavern 的文件夹时，「用户设置」的「杂项」里有一个「从 SillyTavern 重新导入」按钮。点击后先弹出确认框，分「添加」和「覆盖」两部分列出这次导入会做什么，确认后 myTavern 的服务端才读取 SillyTavern 的 `settings.json` 和 `secrets.json` 并导入，然后页面重新载入。

添加的是连接配置。SillyTavern「连接配置」里每个对话补全的配置，以及当前的连接（当前选中的连接配置已经代表它时除外），都作为新的连接配置加入，名字和 SillyTavern 里相同；myTavern 已有同名的连接配置时，新加的那个名字后面加 ` (2)`、` (3)` 等，已有的不会被改动。每个连接配置带上 `secrets.json` 里它那个来源的 API 密钥，作为新的密钥保存，选中 SillyTavern 里它所用的那一个；反向代理的密码同样带过来。myTavern 没有对应连接类型的来源（例如文本补全）不导入，确认框里会列出。

覆盖的只有四项：世界书设置（深度、预算、递归等选项）、全局世界书、全部用户角色及当前用户角色，以及所选预设（这个预设在库里时）。用户角色的头像在 myTavern 里还没有同名文件时，从 SillyTavern 的 `User Avatars` 复制过来。其他设置、已有的连接配置和密钥都不变。可以多次导入，每次都会再添加一遍连接配置。

## 把其他数据从 SillyTavern 带过来

myTavern 的库和 SillyTavern 的用户数据文件夹用的是同样的文件夹结构和文件格式，所以这些数据可以用界面上的导入功能带过来，也可以直接复制文件。复制文件后刷新页面即可看到。

| 数据 | 做法 |
|---|---|
| 聊天记录 | 把 SillyTavern 的 `chats` 里以角色命名的文件夹复制到 `data/default-user/chats`；单个聊天也可以在「管理聊天文件」窗口里点「导入聊天」 |
| 群组 | 把 `groups` 和 `group chats` 两个文件夹里的文件复制到 `data/default-user` 下的同名文件夹 |
| 用户角色 | 在 SillyTavern 的「用户设定管理」里点「备份」导出文件，在 myTavern 的同一个面板里点「恢复」；头像图片在 `User Avatars` 文件夹，复制到 `data/default-user/User Avatars` |
| 全局正则 | 在 SillyTavern 里导出，在 myTavern 的正则设置里点「导入正则」 |
| 快速回复 | 在快速回复设置里点「导入回复集」，或把 `QuickReplies` 里的文件复制到 `data/default-user/QuickReplies` |
| 主题 | 在「用户设置」里点「导入主题文件」 |
| 背景图片 | 在「背景」面板里点「添加背景」上传，或把 `backgrounds` 里的文件复制到 `data/default-user/backgrounds` |

## 没有 SillyTavern 时

电脑上没有 SillyTavern 时，`stDataDir` 留空，所有数据都由你导入到 myTavern 自己的库里：

- 角色卡：在「角色管理」面板点「从文件导入角色」，选择 PNG、JSON、YAML、CHARX 或 BYAF 文件；也可以点「从外部 URL 导入内容」，从 Chub 等网站按链接导入。
- 世界书：在「世界书」面板点「导入」，选择 JSON 文件。
- 预设：在「AI 响应配置」面板点「导入预设」，选择 JSON 文件。

如果手头有从另一台电脑复制过来的 SillyTavern 用户数据文件夹，也可以把它放在这台电脑的任意位置，让 `stDataDir` 指向它，效果和本机装有 SillyTavern 一样。各个面板的详细用法见[角色](/usage/characters)、[世界书](/usage/world-info)和[预设](/usage/presets)。
