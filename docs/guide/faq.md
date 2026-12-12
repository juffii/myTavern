# 常见问题

本页收集刚开始使用 myTavern 时容易遇到的问题，每一条都给出原因和处理办法。遇到报错时，先看两个地方：页面上弹出的提示，以及运行服务的那个窗口里的输出，大多数问题在这两处都有明确的说明。

## 启动

### 双击 Start.bat 后窗口停在 Failed

窗口最后一行是 `Failed. See the messages above.` 时，原因在它上面。提示找不到 `node` 命令，说明没有安装 Node.js，或者安装后还没有重新打开窗口；安装 Node.js 20.11 或更新的版本后再双击 `Start.bat`。是 `npm install` 的报错时，多半是下载依赖失败，检查网络后重试即可。运行要求见[安装与更新](/guide/installation)。

### 提示端口已被占用

启动窗口里出现下面这一行，然后服务退出：

```text
Port 8100 is already in use - is myTavern already running? Close it or change "port" in config.json.
```

最常见的原因是 myTavern 已经在另一个窗口里运行着，这时直接用已经打开的那个就行，或者先把它关掉再启动。如果是别的程序占用了 8100 端口，在 `config.json` 里把 `port` 改成别的数字后重启，见[配置 config.json](/admin/configuration)。

### 浏览器显示无法连接

页面要连接的服务没有在运行。运行服务的窗口被关掉之后，页面就无法连接；重新双击 `Start.bat`，等启动窗口里出现 `myTavern server on http://127.0.0.1:8100`。以前打开过的页面这时会显示「正在等待 myTavern 服务器…」，服务有回应后自动继续。如果你改过端口，地址里的端口也要跟着改；`Start.bat` 打开的是服务实际使用的地址。

### 页面只显示 404 Not Found

这是从终端用 `npm start` 启动、但还没有构建页面时的现象：服务在运行，但没有页面可以提供。停止服务，运行 `npm run build`，再运行 `npm start`。用 `Start.bat` 启动时会自动构建，不会遇到这个问题。

### 修改 config.json 没有生效

`config.json` 只在服务启动时读取，修改后要重启。重启后仍然没有生效的话，看启动窗口里有没有这一行：

```text
[config] config.json is not valid JSON, using defaults
```

有的话说明文件的 JSON 格式有错，服务改用了全部默认值。常见的错误是多了或少了逗号、引号没有配对、路径里用了单个反斜杠。

### 把 host 改成 0.0.0.0 之后服务不启动

`host` 不是本机地址时必须设置密码，否则服务拒绝启动，并在窗口里提示要在 `config.json` 里加上 `auth`。按[远程访问](/admin/remote-access)里的说明设置用户名和密码后再启动。

## 更新之后

### 页面提示「服务端没有提供 /api/…」

完整的提示是「服务端没有提供某个接口：myTavern 服务可能还在运行更新前的版本，请重启服务（关闭并重新运行 Start.bat 或 npm start）后刷新页面」。原因是代码和页面已经更新，但服务还是更新之前启动的那一个，它没有新页面要用的接口。关掉运行服务的窗口，重新启动，然后刷新页面。

### 页面提示 Could not reach the myTavern server，或显示「启动失败」

这两种情况都是页面连不上服务：服务已经停止，或者运行它的窗口被关掉了。操作不会写入磁盘，也不会丢失已经保存的内容。重新启动服务，然后刷新页面，或点「启动失败」下面的「重试」。

### 更新后页面看起来还是旧的

浏览器会把页面保存在本机，打开时先显示保存的那一份。刷新一次页面即可换到新版本。

## 连接与生成

### 回复是一段以「（模拟回复）」开头的文字

当前用的是「模拟（离线测试）」连接，它不访问任何模型。在「API 连接」面板的「聊天补全来源」里选择你的服务商，填写密钥并点「连接」，见[第一次对话](/guide/first-chat)。

### 点「连接」后显示「无连接...」

弹出的提示会说明原因。提示「缺少密钥」，是这个来源还没有保存密钥，在密钥输入框里粘贴后再点「连接」。提示输入有效的 API URL，是「自定义端点（基础 URL）」没有填，或者不是以 `http://` 或 `https://` 开头的地址。用「自定义（兼容 OpenAI）」连接不上时，试试在地址末尾加上 `/v1`。

还要注意，向模型发请求的是 myTavern 的服务端，不是浏览器。所以需要能访问到 API 的是运行 myTavern 的那台电脑；用手机远程访问时，手机能不能访问 API 没有关系。

### 生成失败

生成出错时页面会弹出标题为「生成失败」的提示，内容是模型服务返回的错误信息，例如密钥无效、余额不足、模型名不对或上下文超长，按信息处理即可。启动窗口里对应的那一行也会显示这个错误，并给出日志文件的路径，文件里是这次请求发出的完整提示词，见[数据与备份](/admin/data-and-backups)。想单独验证连接是否可用，在「API 连接」面板点「发送测试消息」。

### 模型没有调用工具

先看「智能体」面板。「工具调用方式」为「关闭」时不会向模型提供工具。面板里出现警告，说当前的「提示词后处理」会去掉工具时，到「API 连接」面板把「提示词后处理」改成「未选择」或带「（含工具）」的选项。面板底部的工具列表为空时，说明还没有任何工具被注册：工具由角色卡的脚本和扩展注册，角色卡的脚本需要先安装酒馆助手才能运行。更多说明见[智能体概览](/agent/overview)。

## SillyTavern 数据

### 看不到 SillyTavern 里的角色

myTavern 找到 SillyTavern 的文件夹时，启动窗口里会有一行以 `SillyTavern characters, world books and presets (read-only):` 开头的输出。没有这一行，说明没有找到。在 `config.json` 里把 `stDataDir` 设为 SillyTavern 的用户数据文件夹，也就是里面有 `characters` 子文件夹的那一层，一般是 `SillyTavern/data/default-user`，而不是 SillyTavern 的根目录；路径用正斜杠，改完重启。

有这一行但个别角色不见了，可能是之前在 myTavern 里把它删除或改名了，处理办法见[使用 SillyTavern 的数据](/guide/sillytavern-data)。

### 看不到在 SillyTavern 里的聊天记录、设置和密钥

这是预期的行为。myTavern 只读取 SillyTavern 的角色卡、世界书和预设，聊天记录、设置和 API 密钥是各自独立的。把聊天记录等数据带过来的办法见[使用 SillyTavern 的数据](/guide/sillytavern-data)。

## 扩展与角色卡脚本

### 安装扩展时提示找不到 git

提示是「找不到 git：从 Git 安装扩展需要先安装 Git 并加入 PATH」。第三方扩展是用 Git 克隆下来的，所以这台电脑上要装有 Git。安装 Git 之后，关掉 myTavern 再重新启动，让服务能找到它，然后重新安装扩展。

### 安装扩展时提示同名文件夹已存在，或不是 SillyTavern 扩展

同名文件夹已存在，说明这个扩展装过，或上次安装留下了文件夹，先在「管理扩展程序」里把它删除再安装。提示仓库根目录没有有效的 `manifest.json`，说明填的地址不是一个扩展仓库的地址，检查地址是否正确。

### 角色卡自带的脚本或界面没有运行

角色卡里的脚本、前端界面和模板依赖酒馆助手、提示词模板这两个第三方扩展，myTavern 不自带它们，需要像在 SillyTavern 里一样从 Git 地址安装，见[安装扩展](/extensions/installing)和[酒馆助手](/extensions/tavern-helper)。

### 装了某个扩展之后页面出问题

在地址后面加上 `?safemode` 再打开，例如 `http://127.0.0.1:8100/?safemode`，页面会跳过所有第三方扩展。然后在「扩展程序」面板的「管理扩展程序」里停用或删除有问题的扩展，再去掉 `?safemode` 重新打开。

## 智能体与工具

### 工具提示运行命令未开启

AI 工具想运行命令或读写任意位置的文件时，得到的提示是 `Running commands is off. To allow it, set "allowShell": true in config.json and restart myTavern.`，或者界面上显示「本机文件夹未开启」。这个功能默认关闭。确认需要之后，在 `config.json` 里设置 `"allowShell": true` 并重启 myTavern。打开之前请先了解它意味着什么，见[文件与命令](/agent/files-and-commands)和[权限](/agent/permissions)。

## 远程访问

### 通过反向代理访问时页面能打开，但操作都失败

接口返回 403 和 `forbidden origin` 时，是反向代理没有把原始的主机名传给 myTavern。让代理原样转发 `Host` 请求头，或设置 `X-Forwarded-Host`，见[远程访问](/admin/remote-access)。

### 用手机访问时生成到一半就断了

聊天回复在连接断开后由服务器继续接收：重新打开这个聊天，回复会从当时的位置接着显示下去。回复要调用工具时，工具在页面重新打开这个聊天后才运行。其他请求，例如静默生成和上下文压缩，连接断开时仍会中止。见[后台生成](/agent/background-generation)。
