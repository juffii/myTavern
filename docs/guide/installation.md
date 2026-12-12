# 安装与更新

myTavern 由两部分组成：一个在你电脑上运行的 Node.js 服务，和一个在浏览器里打开的页面。本页说明运行它需要什么、怎样取得代码并启动、怎样停止和更新，以及第一次启动时会创建哪些文件。

## 运行要求

需要 Node.js 20.11 或更新的版本，安装 Node.js 时会一并装上 npm。安装后在终端里运行 `node --version` 能看到版本号，就说明可以用了。

Git 不是启动所必需的，但下面几件事要用到它，建议一并安装：

- 用 `git clone` 取得代码、用 `git pull` 更新。
- 从 Git 地址安装和更新第三方扩展，酒馆助手和提示词模板都是这样安装的。
- 启动时自动更新用 Git 克隆下来的服务器插件。
- 在 Windows 上，AI 工具运行命令时默认使用 Git 自带的 Git Bash；找不到时改用 PowerShell。

浏览器用当前版本的 Chrome、Edge 等即可。首次安装依赖需要联网。

## 获取代码

装了 Git 的话，在想放置 myTavern 的位置打开终端，克隆仓库：

```bash
git clone https://github.com/jyf050709/myTavern.git
cd myTavern
```

不用 Git 的话，从项目的 Releases 页面下载发行包，解压到一个文件夹即可。发行包有两种。文件名以 `windows-x64` 结尾的自带 Node.js 和全部依赖，解压后双击 `Start.bat` 就能用，不需要另外安装 Node.js。另一种适用于所有系统，页面已经构建好，第一次启动时只需要安装依赖。之后的更新就是把新的发行包解压到同一个文件夹。

想用容器运行，见[用 Docker 运行](/guide/docker)。

## 用 Start.bat 启动（Windows）

在 Windows 上双击文件夹里的 `Start.bat`。它每次启动都会依次做这几件事：

1. 检查依赖。还没有 `node_modules`，或者 `package.json`、`package-lock.json` 的内容和上次安装时不同，就运行 `npm ci`，按 `package-lock.json` 里记录的版本重新安装依赖。
2. 检查页面。页面还没有构建过，或者源码的内容和上次构建时不同，就运行 `npm run build`。
3. 启动服务，并让这个窗口一直开着显示服务的输出。
4. 服务就绪后，用默认浏览器打开它的地址。

第一次启动要下载依赖并构建页面，需要几分钟；之后没有变化时这两步都会跳过。服务就绪时窗口里出现下面这样的几行，然后浏览器自动打开：

```text
myTavern 0.1.0 (SillyTavern 1.19.0 compatible)

  Data folder       D:\Apps\myTavern\data\default-user
  Generation log    summary, full prompts in D:\Apps\myTavern\data\default-user\logs\generations

myTavern server on http://127.0.0.1:8100
Keep this window open while you use myTavern. Ctrl+C stops the server.
Launching in a browser: default...
```

不想让它自动打开浏览器，或者想换一个浏览器，改 `config.json` 里的 `browserLaunch`，见[配置 config.json](/admin/configuration)。页面是在服务还没有回应时打开的话（比如服务正在重启），它会显示「正在等待 myTavern 服务器…」，服务有回应后自动继续，不需要手动刷新。

安装或构建失败时，窗口会停在 `Failed. See the messages above.`，原因在它上面的输出里。

## 从终端启动

其他系统，或者想自己控制每一步时，在 myTavern 文件夹里依次运行：

```bash
npm install
npm run build
npm start
```

`npm install` 安装依赖。`npm run build` 把页面构建到 `dist/web`，并构建内置的角色 Lyra。`npm start` 启动服务，页面和接口都由它在 `http://127.0.0.1:8100` 提供。跳过构建直接 `npm start` 的话，服务能启动，但没有页面可以打开。

`npm run dev` 是给修改 myTavern 自身代码的人用的开发模式：它同时启动服务和 Vite 开发服务器，服务在源码变化时自动重启，页面在 `http://localhost:5173` 打开。详见[参与开发](/dev/contributing)。

Linux 和 macOS 上也可以运行 `./start.sh`。它做的事和 `Start.bat` 一样：依赖或源码有变化时重新安装、重新构建，然后启动服务，并在有桌面环境时打开浏览器。

## 地址与端口

默认地址是 `http://127.0.0.1:8100`，只有这台电脑自己能访问。端口由 `config.json` 的 `port` 决定，修改后重启生效，见[配置 config.json](/admin/configuration)。`Start.bat` 打开的始终是 8100 端口，改了端口后需要自己在浏览器里输入新地址。想在手机或另一台电脑上使用，见[远程访问](/admin/remote-access)。

## 停止

关闭运行服务的那个窗口，或者在窗口里按 Ctrl+C，服务就停止了。已经打开的页面还会留在浏览器里，但服务停止后无法生成回复，也无法保存修改，重新启动服务并刷新页面后恢复正常。

## 更新

更新分三步：取得新代码，重启服务，刷新页面。

用 Git 的话在 myTavern 文件夹里运行 `git pull`；用压缩包的话把新的压缩包解压到原来的文件夹，覆盖旧文件。你的数据在 `data` 文件夹和 `config.json` 里，它们不属于代码，两种方式都不会动到。

然后关掉正在运行的服务，再启动一次。用 `Start.bat` 启动时，它会按上面的规则发现依赖或源码变了，自动重新安装依赖、重新构建页面。从终端启动时自己再运行一遍 `npm install`、`npm run build` 和 `npm start`。

用 Git 取得代码时，这几步可以交给脚本：Windows 上双击 `UpdateAndStart.bat`，其他系统运行 `./start.sh --update`。它们先执行 `git pull`，再照常启动。

最后刷新浏览器里的页面。浏览器会把页面保存在本机，打开时先显示保存的那一份，同时在后台取新的；如果你还没有在页面上操作，它会自己换到新版本，否则需要手动刷新一次。只更新了代码而没有重启服务时，页面会提示服务端没有提供某个接口，处理办法见[常见问题](/guide/faq)。

内置角色 Lyra 随 myTavern 一起更新：新版本启动时会用新的内容替换 Lyra 的角色卡、世界书和预设，你对它们的修改会丢失，想保留修改请先复制一份再改。你删除过的 Lyra 不会被重新装回来。第三方扩展不随 myTavern 更新，在「扩展程序」面板的「管理扩展程序」里单独更新，见[安装扩展](/extensions/installing)。

## 首次启动创建的内容

第一次启动时，服务会在 myTavern 文件夹里创建这些内容：

- `config.json`：服务的配置，写入的是各项的默认值，见[配置 config.json](/admin/configuration)。
- `data` 文件夹：你的全部数据，包括角色卡、世界书、预设、聊天、设置和 API 密钥，见[数据与备份](/admin/data-and-backups)。
- 内置角色 Lyra，连同名为 Lyra 的世界书和预设。Lyra 是 myTavern 自带的助手，见 [Lyra 概览](/lyra/overview)。
- 名为 Default 的预设。只有在一个预设都没有时才会创建。
- 一个名为「模拟（离线测试）」的连接。它不访问任何 API，只返回一段固定的模拟回复，用来在配置真正的连接之前确认界面能用。

电脑上装有 SillyTavern 时，它的角色卡、世界书和预设也会直接显示出来，见[使用 SillyTavern 的数据](/guide/sillytavern-data)。接下来可以按[第一次对话](/guide/first-chat)添加连接并开始聊天。
