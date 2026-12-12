# 配置 config.json

`config.json` 是 myTavern 服务端的配置文件，决定服务监听的地址和端口、访问密码和用户账户、数据放在哪里、是否允许 AI 工具在这台电脑上运行命令等。本页列出它的全部配置项、默认值和含义，以及可以覆盖它们的环境变量。界面里的各种选项不在这个文件里，它们保存在数据文件夹的设置中，见[设置](/usage/settings)。

## 文件位置与生效时机

`config.json` 在 myTavern 文件夹里，和 `Start.bat` 同一层。第一次启动时服务会创建它，并写入每一项的默认值；之后服务不会再改写它，只有你自己编辑。

服务只在启动时读取一次这个文件，所以修改后要重启 myTavern 才生效。

文件是标准的 JSON：不能有注释，最后一项后面不能有多余的逗号，Windows 路径用正斜杠（`D:/SillyTavern`）或双反斜杠。某一项不写时使用它的默认值。如果文件不是合法的 JSON，服务会在启动窗口里输出 `[config] config.json is not valid JSON, using defaults`，然后全部按默认值运行，你设置的端口、密码等都不会生效，改完后留意一下启动窗口里有没有这一行。

## 全部配置项

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `port` | `8100` | 服务监听的端口 |
| `host` | `"127.0.0.1"` | 服务监听的地址。默认只有本机能访问；设为 `"0.0.0.0"` 让其他设备也能访问，此时必须设置 `auth`，或者开启用户账户并给每个管理员设置密码 |
| `auth` | 不设置 | 访问密码，形如 `{ "username": "...", "password": "..." }`。设置后整个界面和所有接口都要先通过浏览器的用户名密码验证 |
| `stDataDir` | 自动探测 | SillyTavern 的用户数据文件夹，如 `D:/SillyTavern/data/default-user`。它里面的角色卡、世界书和预设会只读显示在 myTavern 里 |
| `dataDir` | `"data"` | myTavern 存放自己数据的文件夹。相对路径从 myTavern 文件夹算起，也可以写绝对路径 |
| `logGenerations` | `"summary"` | 生成日志的详细程度：`"summary"`、`"full"` 或 `"off"` |
| `allowShell` | `false` | 是否允许 AI 工具在这台电脑上运行命令、读写任意位置的文件 |
| `shellPath` | 不设置 | 运行命令所用的 shell 的路径。不设置时用 bash（Windows 上是 Git Bash），找不到则在 Windows 上用 PowerShell，其他系统用 sh |
| `allowKeysExposure` | `false` | 是否允许在页面里查看和复制已保存的 API 密钥原文 |
| `enableServerPlugins` | `false` | 是否加载数据文件夹下 `plugins` 里的 SillyTavern 服务器插件 |
| `enableServerPluginsAutoUpdate` | `true` | 加载服务器插件之前，是否先用 Git 更新那些从 Git 克隆下来的插件 |
| `performance.lazyLoadCharacters` | `false` | 角色列表是否只加载列表所需的字段，角色卡的完整内容到打开时再读取 |
| `extensions.autoUpdate` | `true` | myTavern 跟随的 SillyTavern 版本变化后第一次打开页面时，是否先用 Git 更新声明了自动更新的第三方扩展再加载它们 |
| `enableUserAccounts` | `false` | 是否开启用户账户：每个人登录自己的账户，数据放在 `data/<句柄>/` |
| `enableDiscreetLogin` | `false` | 登录页是否不列出用户，改为要求输入句柄和密码 |
| `sessionTimeout` | `-1` | 登录会话的时长，单位是秒。正数表示最后一次续期之后这么多秒结束；`0` 表示关闭浏览器时结束；负数表示 400 天 |
| `perUserBasicAuth` | `false` | 浏览器的登录框是否改为接受用户的句柄和密码。需要同时设置 `auth` 并开启账户 |
| `sso.autheliaAuth` | `false` | 是否按受信任代理发来的 `Remote-User` 请求头登录对应的用户 |
| `sso.authentikAuth` | `false` | 是否按受信任代理发来的 `X-Authentik-Username` 请求头登录对应的用户 |
| `sso.trustedProxies` | `["::1", "127.0.0.1"]` | 上面两个请求头只在来自这些地址（IP 或 CIDR 网段）的请求中采用；`["*"]` 表示任何地址 |
| `rateLimiting.preferRealIpHeader` | `false` | 限制尝试次数时，是否还按代理在 `X-Real-IP` 或 `X-Forwarded-For` 里给出的原始地址计数 |
| `rateLimiting.basicAuthMaxAttempts` | `5` | 同一地址每分钟允许的站点密码失败次数，`0` 表示不限制 |
| `rateLimiting.accountsLoginMaxAttempts` | `5` | 同一地址每分钟允许的登录尝试次数，`0` 表示不限制 |
| `rateLimiting.accountsRecoverMaxAttempts` | `5` | 同一地址每 5 分钟允许的找回密码尝试次数，`0` 表示不限制 |
| `rateLimiting.accountsResetMaxAttempts` | `5` | 同一地址每 5 分钟允许填错「重置一切」重置码的次数，`0` 表示不限制 |
| `backups.allowFullDataBackup` | `true` | 是否允许在帐户面板和管理员面板里下载用户整个文件夹的备份 |

## 地址、端口与密码

`host` 和 `port` 决定从哪里能打开 myTavern。默认的 `127.0.0.1` 只接受本机的连接。要从手机或别的电脑访问，把 `host` 改成 `"0.0.0.0"`，并且必须同时设置 `auth`，或者开启用户账户。`host` 不是 `127.0.0.1`、`localhost` 或 `::1` 而又没有设置 `auth` 时，下面两种情况服务都会拒绝启动，并在窗口里说明原因：没有开启账户；开启了账户，但有启用的管理员没有密码。

`auth` 只有在 `password` 非空时才生效。它对本机访问同样有效，设置之后在这台电脑上打开页面也要输入密码。完整的做法和安全建议见[远程访问](/admin/remote-access)。

`Start.bat` 打开的始终是 `http://127.0.0.1:8100`，改了端口之后需要自己在浏览器里输入新地址。

## SillyTavern 文件夹与数据文件夹

`stDataDir` 的探测规则、填写方法和它带来的效果见[使用 SillyTavern 的数据](/guide/sillytavern-data)。没有安装 SillyTavern 时它是空字符串，不需要处理。

`dataDir` 一般不用改。想把数据放到别的磁盘时，先停止服务，把现有的 `data` 文件夹移到新位置，再把 `dataDir` 改成新路径。数据文件夹里有什么见[数据与备份](/admin/data-and-backups)。

## 用户账户

`enableUserAccounts` 打开后，每个人登录自己的账户，各有自己的角色卡、聊天、设置和 API 密钥；原有的数据属于默认用户 `default-user`。登录页、会话、通过代理登录（`sso`、`perUserBasicAuth`）、尝试次数的限制（`rateLimiting`）和备份下载（`backups`）的完整说明见[用户账户](/admin/accounts)。

## 生成日志

`logGenerations` 控制每次向模型发请求时记录什么：

- `"summary"`：启动窗口里每次请求显示一行、每个结果显示一行，包括来源、模型、耗时和 token 用量；完整的提示词和回复写入用户文件夹的 `logs/generations`，每次请求一个文本文件，只保留最新的 200 个。
- `"full"`：在此基础上，把完整的提示词和回复也显示在启动窗口里。
- `"off"`：不显示，也不写文件。

排查「模型实际收到了什么」时，这些文件最直接。它们包含聊天的全部内容，不要随意发给别人。

## 让 AI 工具运行命令

`allowShell` 默认关闭。关闭时，AI 工具能直接读写的本机文件只限于 myTavern 为工具准备的两个文件夹（用户文件夹里的 `scratch` 和 `storage`）。打开之后，工具才能在这台电脑上运行命令、读写其他位置的文件、把聊天开在某个文件夹里，以及预览其他文件夹和本机端口上的页面。开启了用户账户时，这些只对管理员开放，其他用户仍然只能使用自己的 `scratch` 和 `storage`。

这个开关默认关闭的原因是：页面里运行的任何脚本，包括角色卡自带的脚本，都能像界面一样向服务端发请求，服务端无法区分。打开它之后，工具每次运行命令前页面仍会先征求你的同意，除非你把权限模式设成了绕过。请只在了解这一点之后打开，详见[文件与命令](/agent/files-and-commands)和[权限](/agent/permissions)。

`shellPath` 用来指定另一个 shell。文件名里带有 `powershell` 或 `pwsh` 的按 PowerShell 的方式调用，其余的按 bash 的方式调用。

## 密钥、插件与角色加载

`allowKeysExposure` 关闭时，页面里只显示密钥的最后三位，「管理 API 密钥」里复制密钥会失败，脚本也读不到密钥原文。打开后这些都放开。除非确实需要取回密钥，否则保持关闭。

`enableServerPlugins` 打开后，服务启动时会加载数据文件夹下 `plugins` 里的每个插件。服务器插件是任意的 Node.js 代码，以 myTavern 服务的权限运行，只使用来源可信的插件，见[服务器插件](/extensions/server-plugins)。

`extensions.autoUpdate` 和 SillyTavern 的同名配置项作用相同。SillyTavern 在自己升级后第一次打开页面时更新扩展；myTavern 的每个版本跟随某个 SillyTavern 版本，更新 myTavern 使跟随的版本变化后，第一次打开页面时更新扩展。只更新没有被禁用、并且在 `manifest.json` 里写了 `"auto_update": true` 的第三方扩展，每个最多等一分钟，更新完再加载，所以页面直接运行新版本。更新期间右上角显示「正在自动更新扩展程序」的提示。关掉后扩展只在「管理扩展程序」里手动更新，见[安装扩展](/extensions/installing)。

`performance.lazyLoadCharacters` 关闭时，页面启动后会在后台把每张角色卡的完整内容都读一遍，扩展能看到所有角色的完整数据。打开后只读列表字段，打开某个角色时才读它的角色卡，角色很多或通过较慢的网络访问时启动更快，但依赖完整角色数据的扩展只能看到列表字段。

## 环境变量

下面的环境变量在启动服务时设置，优先于 `config.json` 里对应的项：

| 环境变量 | 覆盖的配置项 | 说明 |
|---|---|---|
| `ST_DATA_DIR` | `stDataDir` | SillyTavern 的用户数据文件夹 |
| `MYTAVERN_PORT` | `port` | 端口 |
| `MYTAVERN_HOST` | `host` | 监听地址 |
| `MYTAVERN_USERNAME`、`MYTAVERN_PASSWORD` | `auth` | 访问密码；设置了 `MYTAVERN_PASSWORD` 才生效，不会写进 `config.json` |
| `MYTAVERN_CONFIG` | 无 | `config.json` 的路径，默认在 myTavern 文件夹里 |
| `MYTAVERN_DATA_DIR` | `dataDir` | 数据文件夹 |
| `MYTAVERN_LOG` | `logGenerations` | `summary`、`full` 或 `off` |
| `MYTAVERN_ACCOUNTS` | `enableUserAccounts` | `1` 开启，`0` 关闭；其他值时用 `config.json` 里的设置 |
| `MYTAVERN_DISCREET_LOGIN` | `enableDiscreetLogin` | `1` 开启，`0` 关闭；其他值时用 `config.json` 里的设置 |
| `MYTAVERN_PER_USER_BASIC_AUTH` | `perUserBasicAuth` | `1` 开启，`0` 关闭；其他值时用 `config.json` 里的设置 |
| `MYTAVERN_SESSION_TIMEOUT` | `sessionTimeout` | 会话时长的秒数；不是数字时用默认值 `-1` |

另有 `MYTAVERN_BROWSER`，它不对应配置项，用来指定服务器给预览截图时所用的 Chromium 浏览器，见[预览与工作台](/agent/previews)。

在 Windows 的命令提示符里临时换一个端口启动：

```bat
set MYTAVERN_PORT=8200
npm start
```

## 示例

第一次启动时写入的文件，在没有探测到 SillyTavern 的电脑上是这样的：

```json
{
  "allowKeysExposure": false,
  "allowShell": false,
  "port": 8100,
  "host": "127.0.0.1",
  "stDataDir": "",
  "dataDir": "data",
  "logGenerations": "summary",
  "enableServerPlugins": false,
  "enableServerPluginsAutoUpdate": true,
  "performance": {
    "lazyLoadCharacters": false
  },
  "extensions": {
    "autoUpdate": true
  },
  "enableUserAccounts": false,
  "enableDiscreetLogin": false,
  "sessionTimeout": -1,
  "perUserBasicAuth": false,
  "sso": {
    "autheliaAuth": false,
    "authentikAuth": false,
    "trustedProxies": [
      "::1",
      "127.0.0.1"
    ]
  },
  "rateLimiting": {
    "preferRealIpHeader": false,
    "basicAuthMaxAttempts": 5,
    "accountsLoginMaxAttempts": 5,
    "accountsRecoverMaxAttempts": 5,
    "accountsResetMaxAttempts": 5
  },
  "backups": {
    "allowFullDataBackup": true
  }
}
```

让同一个局域网里的手机也能访问，改这两处，其余不变：

```json
{
  "host": "0.0.0.0",
  "auth": { "username": "me", "password": "a-long-password-of-your-own" }
}
```

允许 AI 工具运行命令，并指定用 PowerShell：

```json
{
  "allowShell": true,
  "shellPath": "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
}
```
