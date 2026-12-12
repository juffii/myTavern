# 服务器插件

服务器插件是运行在 myTavern 服务器进程里的 Node.js 模块，为页面和扩展提供额外的接口。myTavern 按 SillyTavern 的规则加载 SillyTavern 的服务器插件，插件得到的接口与在 SillyTavern 中相同。本页说明如何开启服务器插件、插件放在哪里、如何加载、插件能拿到什么，以及如何从 Git 安装和更新。

::: warning 安全提示
服务器插件是任意的 Node.js 代码，以 myTavern 服务器的权限运行，能读写这台电脑上的文件、访问网络、执行命令。只安装来源可信、你了解其用途的插件。
:::

## 开启服务器插件

服务器插件默认关闭。在 myTavern 文件夹的 `config.json` 里设置：

```json
{
  "enableServerPlugins": true,
  "enableServerPluginsAutoUpdate": true
}
```

| 配置项 | 默认值 | 作用 |
|---|---|---|
| `enableServerPlugins` | `false` | 启动时加载 `data/plugins` 中的插件 |
| `enableServerPluginsAutoUpdate` | `true` | 加载前对用 Git 克隆的插件执行更新 |

改动后重启 myTavern 才生效。插件在服务器开始监听之前加载；服务器退出时，各插件的 `exit` 函数会被调用。其他配置项见[配置](/admin/configuration)。

## 插件放在哪里

插件放在数据目录的 `plugins` 文件夹，默认是 `data/plugins`。myTavern 启动时，这个文件夹不存在就创建它，并在其中放一个 `package.json`（`"type": "commonjs"`），与 SillyTavern 的插件文件夹相同，使插件里的 `.js` 文件按 CommonJS 加载。

文件夹里的每一项都被当作一个插件：

- 单个 `.js`、`.cjs` 或 `.mjs` 文件。
- 一个文件夹：有 `package.json` 时从它的 `main` 指定的文件进入，否则依次尝试 `index.js`、`index.cjs`、`index.mjs`。

## 插件的接口

插件模块导出以下内容（也可以放在默认导出里）：

| 导出 | 要求 |
|---|---|
| `info` | 对象，含字符串字段 `id`、`name`、`description`。`id` 只能由小写字母、数字、`_` 和 `-` 组成，且不能与其他插件重复 |
| `init(router)` | 必需。收到一个 Express Router，插件在上面注册自己的路由 |
| `exit()` | 可选。服务器退出时调用 |

插件注册的路由挂在 `/api/plugins/<id>` 下，例如 `id` 为 `office` 的插件注册了 `/parse`，地址就是 `/api/plugins/office/parse`。请求先经过与 SillyTavern 相同的解析：JSON 和 URL 编码的请求体，上限 500 MB。`request.user` 与 SillyTavern 关闭多用户时相同：`profile` 是默认用户，`directories` 给出各类数据的文件夹，对应 myTavern 数据目录中按 SillyTavern 用户目录布局的 `library`，其中扩展、向量和备份三项分别指向数据目录下的 `extensions`、`vectors` 和 `backups`。

## 从 Git 安装与更新

服务器插件没有安装界面。把插件仓库克隆到插件文件夹里即可：

```
cd data/plugins
git clone <插件的 Git 地址>
```

如果插件的说明要求额外的步骤（例如安装依赖），在插件自己的文件夹里按说明完成，然后重启 myTavern。

`enableServerPluginsAutoUpdate` 开启时，myTavern 每次启动都会检查 `plugins` 中每个作为 Git 仓库根目录的文件夹：拉取远端，落后于上游分支时执行 `git pull`，结果打印在服务器终端里。没有安装 Git 时跳过更新并打印提示。不是 Git 仓库的插件不受影响。

## 查看加载结果

打开「扩展程序」抽屉，点击「管理扩展程序」，列表底部的「服务器插件」一组列出 `data/plugins` 中的每个插件和它的加载结果：加载成功时显示「已加载」，注册了路由时显示「已加载，路由位于 /api/plugins/……」；加载失败时显示原因，例如缺少入口文件、`info` 缺少字段、`id` 不合法或重复、没有 `init` 函数。服务器插件未开启时，这里会提示如何开启。服务器终端里也会打印每个插件的加载信息。

## 需要服务器插件的功能

Data Bank 的两项功能依赖 SillyTavern 的服务器插件：从 MediaWiki 和 Fandom 抓取页面需要 `fandom` 插件，转换 Word、Excel、PowerPoint 和 OpenDocument 文档需要 `office` 插件。安装并开启后，这些功能会自动可用，见[向量存储与 Data Bank](/extensions/vectors-data-bank)。
