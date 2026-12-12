# 更新日志

本页记录 myTavern 每个版本的变化。每次发布都会在最上面加一节，写明这个版本新增、更改和修复了什么；版本号与 `package.json` 里的一致。还没有发布的版本标为「未发布」。

## 0.1.0（2026-12-12）

第一个公开版本。它包含以下内容：

- 对话即智能体会话：一次回复中，AI 可以多次调用扩展、脚本和角色卡提供的工具，并根据结果继续写。调用和结果保存在聊天记录里，重新生成、切换候选回复和分支各自带着自己的工具记录。见[对话即智能体会话](/agent/overview)。
- 权限：工具改动数据、访问网络或运行命令前先询问，写入世界书、预设和角色卡时显示改动清单，可以只应用勾选的部分。许可按工具所属的应用记录，可以随时收回。见[权限](/agent/permissions)。
- 撤销工具改动：重新生成或删除消息时，可以把工具对角色卡、世界书、预设和聊天变量的改动一并还原。见[撤销工具改动](/agent/undo)。
- SillyTavern 的数据格式：PNG 和 JSON 角色卡、世界书、对话补全预设、正则、快速回复和 JSONL 聊天文件。兼容层对应 SillyTavern 1.19.0。见[兼容范围](/dev/compatibility)。
- 独立运行：不需要安装 SillyTavern；本机装有 SillyTavern 时直接显示它的角色卡、世界书和预设，修改存进 myTavern 自己的库。见[使用 SillyTavern 的数据](/guide/sillytavern-data)。
- 第三方扩展从 Git 地址安装，包括酒馆助手和提示词模板；也支持 SillyTavern 的服务器插件。见[安装与管理扩展](/extensions/installing)和[服务器插件](/extensions/server-plugins)。
- 内置助手 Lyra：读写角色卡、世界书和预设，在标签页里试玩角色，回答 myTavern 的用法。她的工具需要酒馆助手。见[认识 Lyra](/lyra/overview)。
- 世界书资源管理器：文件夹、按扩展名区分的条目类型和图片条目，以及激活记录。见[世界书](/usage/world-info)。
- 上下文管理：上下文占用、用量与费用统计、上下文压缩和提示词缓存的命中预测。见[上下文管理](/extensions/context-manager)和[提示词缓存](/extensions/prompt-caching)。
- 本机文件与命令、预览与工作台，以及关闭页面后继续进行的后台生成。见[本机文件与命令](/agent/files-and-commands)、[预览与工作台](/agent/previews)和[后台生成](/agent/background-generation)。
- 随 myTavern 提供的内置扩展：角色表情、图像生成、Data Bank、快速回复、正则、连接配置、向量存储和上下文管理。见[安装与管理扩展](/extensions/installing)。
- 设置访问密码后从手机或其他电脑访问，也可以用 Docker 运行。见[远程访问](/admin/remote-access)和[用 Docker 运行](/guide/docker)。
- 用户账户：几个人共用一个 myTavern，各自登录，各有自己的角色卡、聊天、设置和 API 密钥；管理员管理用户，运行命令和安装共用扩展只有管理员能做。账户的格式、登录页和面板与 SillyTavern 的相同。见[用户账户](/admin/accounts)。
- 备份与同步：下载整个账户的备份，用备份（也可以是 SillyTavern 的用户备份）替换现有数据；与另一个 myTavern 或加密的 S3 存储桶双向同步，两边都改了的聊天保留两份，被覆盖的文件保留 30 天，可以撤销上次同步。见[备份与同步](/admin/sync)。
- 向不认识的人开放：登录页可以开放注册，可以用 GitHub 或 Discord 登录（可以只允许某个 Discord 服务器的成员），管理员可以给用户设置存储配额；开启账户后，非管理员用户不能让服务器连接这台电脑和局域网里的私有地址，`config.json` 的 `privateAddressWhitelist` 控制所有请求的这项检查。这些在管理员面板的「登录与限制」里设置，见[用户账户](/admin/accounts#登录与限制)。
