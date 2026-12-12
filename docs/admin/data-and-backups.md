# 数据与备份

你在 myTavern 里的所有东西都保存在一个数据文件夹里，默认是 myTavern 文件夹下的 `data`。本页说明这个文件夹里有什么、myTavern 自动留下哪些备份以及保留多久、生成日志记录了什么、怎样备份或搬迁整个安装，以及哪些文件不能发给别人。

## 数据文件夹里有什么

数据文件夹的位置由 `config.json` 的 `dataDir` 决定，见[配置 config.json](/admin/configuration)。它和 `config.json` 都不属于代码，更新 myTavern 不会动到它们。

你的数据都在数据文件夹里的用户文件夹 `default-user` 中。开启[用户账户](/admin/accounts)后，每个用户有自己的用户文件夹 `data/<句柄>/`，默认用户的就是 `default-user`；各个用户文件夹的内容相同，下面以 `default-user` 为例。用户文件夹的结构和文件格式与 SillyTavern 的用户数据文件夹相同：

| 位置 | 内容 |
|---|---|
| `default-user/characters` | 角色卡（PNG 文件），以及角色的表情图片文件夹 |
| `default-user/chats` | 聊天记录，每个角色一个文件夹，每个聊天一个 JSONL 文件 |
| `default-user/worlds` | 世界书 |
| `default-user/OpenAI Settings` | 预设 |
| `default-user/groups`、`default-user/group chats` | 群组和群组聊天 |
| `default-user/User Avatars` | 用户角色的头像 |
| `default-user/backgrounds` | 背景图片 |
| `default-user/QuickReplies` | 快速回复集 |
| `default-user/themes` | 主题 |
| `default-user/user` | 扩展保存的文件和图片，包括数据库里的附件和图像生成的结果 |
| `default-user/extensions` | 安装的第三方扩展，每个扩展一个文件夹 |
| `default-user/vectors` | 向量存储的索引 |
| `default-user/backups` | 自动备份，见下一节 |
| `default-user/hidden.json` | 在 myTavern 里删除或改名过的 SillyTavern 数据的名单 |

SillyTavern 里只读显示的角色卡、世界书和预设不在这里，它们仍在 SillyTavern 自己的文件夹里；只有在 myTavern 里修改过的才会在用户文件夹里有一份副本，见[使用 SillyTavern 的数据](/guide/sillytavern-data)。

用户文件夹里还有这些 myTavern 自己的文件：

| 位置 | 内容 |
|---|---|
| `default-user/settings.json` | 界面里的全部设置：连接、当前预设、用户角色、世界书设置、全局正则、扩展的设置等 |
| `default-user/secrets.json`、`default-user/script-secrets.json` | API 密钥和代理密码，明文保存 |
| `default-user/logs/generations` | 生成日志 |
| `default-user/usage` | 每次模型请求的用量记录，按月一个文件，「上下文管理」扩展的用量统计来自这里 |
| `default-user/scratch`、`default-user/storage` | 为 AI 工具准备的文件夹：`scratch` 里每个聊天一个草稿文件夹，`storage` 里每个工具一个自己的文件夹 |
| `default-user/generations` | 页面关闭后服务器继续接收的聊天回复，页面回来写进聊天后删除，见[后台生成](/agent/background-generation) |
| `default-user/builtin.json`、`default-user/startup-modules.json`、`default-user/previews.json` | myTavern 记录状态用的小文件 |

数据文件夹这一层放的是整个服务共用的内容：

| 位置 | 内容 |
|---|---|
| `_storage` | 用户记录：每个用户的句柄、名字、身份、是否启用、密码的散列值和头像 |
| `cookie-secret.txt` | 登录会话 cookie 的签名密钥，第一次开启用户账户时生成 |
| `_extensions` | 所有用户共用的第三方扩展；用户自己的 `extensions` 里有同名扩展时，用用户自己的 |
| `plugins` | SillyTavern 服务器插件 |
| `model-pricing.json`、`models-dev.json` | 模型价格表和它的数据来源缓存 |
| `browser` | 服务器给预览截图时所用浏览器的用户数据 |
| `_cache` | 缓存：头像和背景的缩略图、下载的分词器文件和本地嵌入模型 |
| `cache-rule-checks.json` | 缓存规则文档检查的记录 |

从较早的版本升级时，myTavern 第一次启动会把原来的 `library` 文件夹里的内容，以及直接放在数据文件夹里的 `settings.json`、`secrets.json`、`extensions`、`backups` 等文件和文件夹移到 `default-user` 里，启动窗口里有一行以 `[data] Moved` 开头的输出列出移动了什么。如果有文件正被另一个程序占用而无法移动，myTavern 会说明是哪个文件并退出，关掉那个程序后重新启动就会接着移动。

## 自动备份

myTavern 在覆盖或删除你的文件之前，会先把原来的文件复制到用户文件夹的 `backups` 里。有备份的是角色卡、聊天、世界书、预设、快速回复集、群组和群组聊天，以及被删除的背景图片；设置和密钥没有自动备份。

备份按种类分文件夹存放（下表的位置都在 `default-user` 里）：

| 文件夹 | 内容 |
|---|---|
| `backups/chats/<角色>` | 聊天被保存之前的版本 |
| `backups/chats-deleted/<角色>` | 被删除的聊天 |
| `backups/characters` | 角色卡被修改、换头像、改名或删除之前的版本 |
| `backups/worlds`、`backups/presets`、`backups/quick-replies` | 世界书、预设、快速回复集被修改或删除之前的版本 |
| `backups/groups`、`backups/group-chats` | 群组和群组聊天被修改之前的版本 |
| `backups/groups-deleted`、`backups/group-chats-deleted`、`backups/user-avatars`、`backups/backgrounds` | 被删除的群组、群组聊天、用户角色头像和背景图片 |
| `backups/sync`、`backups/import` | 同步覆盖或删除的文件，以及导入备份之前的数据副本，各保留 30 天，见[备份与同步](/admin/sync) |

备份文件的名字是原文件名加上一个时间戳，格式为 `名字.年-月-日-时.扩展名`，例如 `某个聊天.2026-12-11-08.jsonl`。时间戳用的是 UTC 时间，和北京时间差 8 小时。

每个文件每小时最多留一份备份，内容是这个小时里第一次改动之前的样子。所以一个聊天聊了一下午，会留下每个小时开始时的版本，而不是每条消息一份。

备份保留 7 天。服务启动后不久会清理一次，之后每 24 小时清理一次，时间戳超过 7 天的备份文件被删除。名字里没有这种时间戳的文件，直接放在 `backups` 这一层的文件，以及按自己的规则保留 30 天的 `backups/sync` 和 `backups/import` 不受这条规则影响，所以想长期保留的东西可以改个名字，或者复制到别处。

界面里没有恢复备份的功能。要恢复时，先关闭对应的聊天或停止服务，把备份文件复制回用户文件夹里对应的文件夹，去掉文件名里的时间戳，然后刷新页面。例如把 `default-user/backups/chats/某角色/某个聊天.2026-12-11-08.jsonl` 复制为 `default-user/chats/某角色/某个聊天.jsonl`。

## 生成日志

每次向模型发送请求，myTavern 都会在 `default-user/logs/generations` 里写一个文本文件，包含发出的完整提示词、模型的回复，以及模型、耗时和 token 用量。文件名以时间开头，只保留最新的 200 个。启动窗口里对应的那一行末尾会给出文件的路径。

记录的详细程度由 `config.json` 的 `logGenerations` 决定：`summary` 是上面的默认行为，`full` 把完整内容也显示在启动窗口里，`off` 不显示也不写文件。回复和预期不符时，看这些文件能确认模型实际收到了什么。

## 备份整个安装

要备份的只有两样：数据文件夹和 `config.json`。停止服务后把它们复制到别处即可；服务运行时文件可能正在被写入，最好不要在这时复制。`dataDir` 指向了别的位置时，备份那个位置。

`_cache` 可以不备份，里面的内容会在需要时重新生成或重新下载。电脑上装有 SillyTavern 时，只读显示的角色卡、世界书和预设在 SillyTavern 的文件夹里，需要另外备份。

每个用户还可以在「用户设置」的「备份与同步」里下载自己整个用户文件夹的备份，也可以用备份替换现有数据，见[备份与同步](/admin/sync)。开启用户账户时，每个用户还可以在帐户面板里点「下载备份」，得到自己整个用户文件夹的 zip 压缩包，不需要停止服务；管理员可以在管理员面板里下载任何用户的备份。压缩包里不含 API 密钥，除非 `config.json` 打开了 `allowKeysExposure`；`backups.allowFullDataBackup` 设为 `false` 时不能下载。见[用户账户](/admin/accounts#帐户面板)。

## 搬到另一个位置或另一台电脑

1. 停止服务。
2. 在新位置取得 myTavern 的代码，见[安装与更新](/guide/installation)。
3. 把原来的数据文件夹和 `config.json` 复制到新的 myTavern 文件夹里。
4. 启动。在 Windows 上 `Start.bat` 会自动安装依赖并构建页面。

搬到另一台电脑时还要检查 `config.json` 里的路径。`stDataDir` 指向的 SillyTavern 文件夹在新电脑上不存在时，那些只读显示的角色就不会出现，和它们的聊天记录还在用户文件夹里，但要等角色卡回来才能打开。开在某个文件夹里的聊天记的是那个文件夹的绝对路径，新电脑上没有同样的路径时就找不到它了。

## 不要分享的文件

::: warning 密钥是明文保存的
用户文件夹里的 `secrets.json` 和 `script-secrets.json` 是你的 API 密钥原文，`config.json` 里可能有访问密码。求助或分享时不要把这些文件、整个数据文件夹或它的压缩包发给别人。
:::

下面这些文件也包含私人内容，发出去之前先想清楚：

- `default-user/chats`、`default-user/group chats` 和 `default-user/backups` 里的聊天记录。
- `default-user/logs/generations` 里的生成日志，它们包含完整的提示词，也就是角色卡、世界书、用户角色和聊天内容。
- `default-user/settings.json`，里面有你的用户角色描述和连接的地址。
- `browser`，里面是服务器给预览截图用的那个浏览器的用户数据。
- `_storage` 和 `cookie-secret.txt`：前者有用户密码的散列值，拿到后者的人可以伪造任何用户的登录会话。

想把角色卡、世界书或预设分享给别人，用界面里各自的导出功能，得到的文件里没有密钥、设置和聊天记录。
