<p align="center">
  <img src="docs/public/logo.svg" width="96" alt="myTavern">
</p>

<h1 align="center">myTavern</h1>

<p align="center">
  对话即智能体会话的角色扮演前端，兼容 SillyTavern 生态
</p>

<p align="center">
  <a href="https://jyf050709.github.io/myTavern/">文档</a> ·
  <a href="https://jyf050709.github.io/myTavern/guide/installation">安装</a> ·
  <a href="README.en.md">English</a>
</p>

---

myTavern 是一个运行在自己电脑上的角色扮演前端。它使用和 SillyTavern（ST）相同的角色卡、世界书、预设、正则和快速回复，也能安装 ST 的第三方扩展。它的出发点是把整个聊天当作一场持续的智能体会话：AI 写回复时可以调用工具，看到结果后接着写，调用和结果都留在聊天记录里。

<p align="center">
  <img src="docs/public/screenshots/zh/chat.png" width="70%" alt="米拉在回复中调用 check_tide 工具查询潮汐，读到结果后接着回答">
  <img src="docs/public/screenshots/zh/chat-phone.png" width="20%" alt="同一个聊天在手机上打开">
</p>

## 特点

- **回复里可以调用工具。** 一次回复中，AI 可以多次调用工具并根据结果继续写。工具记录是聊天的一部分，重新生成、切换候选回复和分支各自带着自己的记录。
- **ST 的东西直接用。** PNG / JSON 角色卡、世界书、对话补全预设、JSONL 聊天文件都是 ST 的格式。酒馆助手、提示词模板等第三方扩展从 Git 地址安装，方式与在 ST 里相同。兼容层目前对应 SillyTavern 1.19.0。
- **内置助手 Lyra。** 随 myTavern 提供的角色，能读写角色卡、世界书和预设，在真实的标签页里试玩角色并检查结果，也能回答 myTavern 怎么用。她的工具是一个酒馆助手脚本，使用前需要先安装酒馆助手扩展。
- **先问再做，做了能撤。** 工具改动数据、访问网络或运行命令前先请求许可，许可按工具所属的应用（角色卡、预设、脚本或扩展）记录，可以随时收回。重新生成或删除消息时，可以把那条消息里工具对角色卡、世界书、预设和聊天变量的改动一并还原。
- **看得见的上下文。** 上下文占用、用量与费用统计、上下文压缩，以及提示词缓存的命中预测。
- **独立运行，随处访问。** 不需要安装 ST；本机装有 ST 时直接显示它的角色卡、世界书和预设，并且不改动 ST 的文件。设置密码后可以从手机或其他电脑访问。
- **多人共用。** 开启用户账户后，每个人登录自己的账户，各有自己的角色卡、聊天、设置和 API 密钥，账户格式与 ST 的相同。
- **备份与同步。** 一键下载或导入整个账户的备份（也能导入 ST 的用户备份），并与另一台 myTavern 或加密的 S3 存储桶双向同步，同步覆盖的文件保留 30 天，可以撤销。

## 快速开始

需要 [Node.js](https://nodejs.org/) 20.11 或更高版本。安装和更新第三方扩展还需要 [Git](https://git-scm.com/)。

```bash
git clone https://github.com/jyf050709/myTavern.git
cd myTavern
npm install
npm run build
npm start
```

启动后在浏览器打开 <http://127.0.0.1:8100>。

Windows 下可以直接双击 `Start.bat`：它会安装缺少的依赖，在程序更新后重新构建，然后启动服务器并打开浏览器。Linux 和 macOS 上对应的是 `./start.sh`。

其他安装方式：

- **发行包**：在 [Releases](https://github.com/jyf050709/myTavern/releases) 下载。Windows 包自带 Node.js 和依赖，解压后双击 `Start.bat` 即可。
- **Docker**：见[用 Docker 运行](https://jyf050709.github.io/myTavern/guide/docker)。

第一次启动会在程序目录下生成 `config.json` 和数据文件夹 `data`。接下来按[第一次对话](https://jyf050709.github.io/myTavern/guide/first-chat)连接 API、导入角色卡并开始聊天。

## 文档

完整文档在 <https://jyf050709.github.io/myTavern/>，中文和英文内容相同。

| 栏目 | 内容 |
|---|---|
| [指南](https://jyf050709.github.io/myTavern/guide/what-is-mytavern) | myTavern 是什么、安装与更新、第一次对话、使用 SillyTavern 的数据、常见问题 |
| [使用](https://jyf050709.github.io/myTavern/usage/connections) | API 连接、角色卡与用户角色、聊天、预设与提示词、世界书、正则与快速回复、外观与设置 |
| [智能体](https://jyf050709.github.io/myTavern/agent/overview) | 工具调用、权限、撤销工具改动、本机文件与命令、预览与工作台、后台生成 |
| [Lyra](https://jyf050709.github.io/myTavern/lyra/overview) | 认识 Lyra、用 Lyra 写卡与改卡、试玩与检查 |
| [扩展](https://jyf050709.github.io/myTavern/extensions/installing) | 安装与管理扩展、酒馆助手与提示词模板、角色表情、向量存储与 Data Bank、图像生成、上下文管理、提示词缓存、服务器插件 |
| [部署与管理](https://jyf050709.github.io/myTavern/admin/configuration) | config.json、数据与备份、远程访问、用户账户、备份与同步 |
| [开发](https://jyf050709.github.io/myTavern/dev/compatibility) | 兼容范围、注册 AI 工具、参与开发 |

文档的源文件在 [docs/](docs/)，是一个 VitePress 站点。

## 已经在用 SillyTavern

myTavern 独立运行，不需要 ST。如果同一台电脑上装有 ST，myTavern 会找到它的用户数据目录，直接显示其中的角色卡、世界书和预设。在 myTavern 里修改它们时，改动存进 myTavern 自己的库，ST 的原文件保持不变。聊天、设置和 API 密钥归 myTavern 自己，不与 ST 共用。详见[使用 SillyTavern 的数据](https://jyf050709.github.io/myTavern/guide/sillytavern-data)。

## 安全须知

- myTavern 默认只监听 `127.0.0.1`。要让其他设备访问，必须先在 `config.json` 里设置访问密码，或者开启用户账户并给每个管理员设置密码，见[远程访问](https://jyf050709.github.io/myTavern/admin/remote-access)。
- 让 AI 工具在本机运行命令、读写工具文件夹以外的文件，需要在 `config.json` 里打开 `allowShell`，默认关闭。打开前请先读[本机文件与命令](https://jyf050709.github.io/myTavern/agent/files-and-commands)。
- 第三方扩展、角色卡里的脚本和服务器插件都是代码，只安装来源可信的。
- API 密钥保存在数据文件夹里。分享或备份数据文件夹时注意不要把密钥一起交出去。

## 参与

问题和建议请提到 [Issues](https://github.com/jyf050709/myTavern/issues)，也欢迎 Pull Request。

```bash
npm run dev         # 开发模式，界面在 http://localhost:5173
npm test            # 单元测试
npm run typecheck   # 类型检查
```

目录结构、浏览器测试和文档站的构建方法见[参与开发](https://jyf050709.github.io/myTavern/dev/contributing)。

## 许可与致谢

myTavern 以 [AGPL-3.0](LICENSE) 许可发布。

- ST 兼容层参照 [SillyTavern](https://github.com/SillyTavern/SillyTavern)（AGPL-3.0）实现。`src/web/styles/`、`src/web/locales/`、`src/server/st/`、`public/img/` 和 `public/sounds/` 中由 `scripts/sync-st.ts` 写入的文件取自 SillyTavern。
- `src/web/st/function-sandbox.ts` 取自 [ST-Prompt-Template](https://github.com/zonde306/ST-Prompt-Template)（AGPL-3.0）。

感谢 SillyTavern 以及酒馆助手、提示词模板等扩展的作者和社区。
