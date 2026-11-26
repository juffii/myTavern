# 扩展

扩展都在「扩展程序 → 管理扩展」里管理。myTavern 的扩展与 SillyTavern 的扩展相互独立：不读取 ST 的扩展目录，在 myTavern 里安装、删除也不影响 ST。

| 类别 | 说明 |
|---|---|
| 内置扩展 | ST 自带的扩展：快速回复、正则、连接管理器、向量存储、数据库（Data Bank）、图像生成、角色表情，以及 myTavern 自己的上下文管理。始终存在、可停用，也代替同名的已安装扩展（按文件夹名或 manifest 的 `homePage` 仓库名识别），那些副本不会被加载 |
| 第三方扩展 | 安装在 myTavern 的 `data/extensions/`，按 manifest 的 `loading_order` 在启动时加载 `js`／`css`／`i18n` |

内置扩展各自的说明：[角色表情](expressions.md)、[向量存储](vectors.md)、[数据库](data-bank.md)、[图像生成](image-generation.md)、[上下文管理](context-manager.md)。MVU 不是扩展，由角色卡脚本从网络加载。

## 酒馆助手与提示词模板

与 ST 相同，酒馆助手（JS-Slash-Runner）和提示词模板（ST-Prompt-Template）是第三方扩展，在「管理扩展 → 安装扩展」里按 Git 地址安装：

- 酒馆助手：`https://github.com/N0VI028/JS-Slash-Runner`
- 提示词模板：`https://github.com/zonde306/ST-Prompt-Template`

内置角色 Lyra 的工具是她的酒馆助手脚本，没有装酒馆助手时她只能聊天；依赖 MVU、状态栏前端或角色卡脚本的角色卡同样需要酒馆助手，用 EJS 模板的角色卡需要提示词模板。它们的设置、脚本库、前端渲染和工具窗口都是扩展自己的，更新也随上游。

myTavern 为它们提供所用的 ST 接口，包括 `scripts/openai.js` 的 `oai_settings`、`setOpenAIMessages`、`prepareOpenAIMessages`、`createGenerationParameters`、`sendOpenAIRequest`、`ChatCompletion`，作为全局正则列表的 `extension_settings.regex`，以及 `getBiasStrings`、`cleanUpMessage`、`extractReasoningFromData` 等（见 [兼容性](compatibility.md)）。`prepareOpenAIMessages` 用 myTavern 的 prompt 组装按预设排列扩展给出的各部分；扩展自己设置的作者注释、角色注释、用户角色和深度世界书提示词只在它准备的 prompt 里生效，普通生成与 ST 一样由生成过程自己设置这几项。

与 ST 的默认设置一样，`characters` 里每张角色卡都是完整数据，`getPresetList()`（即 `openai_settings` / `openai_setting_names`）里是全部对话补全预设本身；扩展在这些对象上原地修改再保存，酒馆助手改未打开的角色卡、未使用的预设或新建预设都照此进行。ST 的角色端点 `/api/characters/create`、`/edit`、`/import`（`file_type` 表单）、`/all`、`/get`，聊天导入 `/api/chats/import`，用户头像 `/api/avatars/*`，扩展的 `/api/extensions/update`、`/delete` 也可直接调用。

世界书条目和预设提示词上 myTavern 自己的设置（`mytavern`：生命周期、文件夹、锚点）不是 ST 字段，酒馆助手按 ST 字段重建条目时不会带上；经 ST 模块 `scripts/world-info.js` 的 `saveWorldInfo` 和预设管理器的 `savePreset` 保存时，缺这项的条目按 uid / identifier 沿用已保存的设置。

脚本创建的同源 iframe（酒馆助手的消息前端和脚本 iframe 等，`srcdoc` 或 `text/html` Blob）在自己的代码之前先运行 myTavern 的一段前置脚本：iframe 里的 `fetch` 经过与页面相同的权限守卫（AI 工具调用期间读写角色卡、世界书、预设时询问用户），在工具的标签页里与页面共用它的设置和本地存储，错误进入标签页的问题列表。实现见 `src/web/st/frame-guard.ts`。

## 安装与更新

第三方扩展与 ST 一样从 Git 地址安装（可指定分支或标签），需要本机装有 Git：

- **安装**：克隆到 `data/extensions/<仓库名>/` 后立即加载，不必重新载入页面。只接受 HTTP／HTTPS 地址；仓库根目录没有 `manifest.json` 时安装失败，不留下文件。
- **检查更新／更新**：「检查更新」获取所有 Git 安装的扩展的远程分支，显示落后的提交数；「更新」快进到远程分支，新代码在重新载入页面后生效。
- **删除**：删除扩展文件夹，并清除它的停用记录。
- 也可以手动把扩展文件夹复制进 `data/extensions/`，这样的扩展不能更新。

启用、停用、更新或删除正在运行的扩展后，关闭管理窗口时页面会自动重新载入（与 ST 相同）。

## 加载规则

加载遵循 ST 的规则：

- `disabledExtensions` 停用名单；
- `minimum_client_version`，按本机 ST 版本比较；
- `dependencies`，可依赖内置扩展；
- `requires`：myTavern 没有 Extras API，声明了 Extras 模块的扩展不加载；
- 支持 `generate_interceptor` 和 `hooks`（`activate`、`install`、`update`、`delete`、`enable`、`disable`）。

加载失败、缺少依赖等原因会显示在管理窗口里，不影响页面启动。地址加上 `?safemode` 可跳过所有第三方扩展，用于排查把页面弄坏的扩展。

扩展自查更新时调用的 ST 端点 `POST /api/extensions/version`（请求体 `{ extensionName, global }`）已实现：按 ST 返回 `{ currentBranchName, currentCommitHash, isUpToDate, remoteUrl }`，Git 安装会 fetch 远端比较落后数；手动复制的扩展与 ST 一样视为无可更新。小白X（LittleWhiteBox）加载时的更新检查走的正是它。

## ST 模块导入

扩展里 `import ... from '../../../../script.js'`、`'../../../extensions.js'`、`'../../../popup.js'` 这类对 ST 模块的导入，由服务端按 ST 源码的导出名（`src/server/st/modules.json`）生成同名模块，接到 myTavern 的实现上（`public/scripts/` 里有同名文件时直接返回该文件，即从 ST 移植的内置扩展代码与模板）；`chat`、`this_chid`、`name2` 等 ST 中会变化的绑定在每个事件前刷新。myTavern 没有实现的导出仍能导入，调用时在控制台警告。`/lib.js` 与 ST 一样，由服务端把 ST 的 `lib.js` 和其中的库打包成一个模块。

美化类扩展常用的背景库与 ST 相同：`scripts/backgrounds.js` 的 `background_settings`、`loadBackgroundSettings`、`getBackgrounds` 接到 myTavern 的背景面板，面板缩略图带 ST 的 `bgfile` 属性；ST 的 `/api/backgrounds/all` 和 `/api/backgrounds/upload` 也可直接调用（上传只接受图片和视频），扩展因此能安装并切换自带的壁纸。

第三方扩展只能用到 myTavern 实现了的 ST 接口，深度依赖 ST 内部状态或界面的扩展可能部分失效，见 [compatibility.md](compatibility.md)。

扩展如何设置世界书条目和预设提示词的生命周期，见 [prompt.md](prompt.md#在数据里设置生命周期)。

## 服务器插件

SillyTavern 的服务器插件放在 myTavern 的 `data/plugins/`（与 ST 的 `plugins` 目录相互独立），在 `config.json` 里设置 `"enableServerPlugins": true` 并重启后加载。默认关闭：插件是在本机以 myTavern 服务端权限运行的任意 Node 代码，只使用来源可信的插件。

- **放置**：把插件文件夹（通常是 `git clone` 下来的仓库）或单个 `.js`／`.cjs`／`.mjs` 文件放进 `data/plugins/`。插件自己的依赖在插件文件夹里 `npm install`。`data/plugins/package.json`（`"type": "commonjs"`）由 myTavern 创建，与 ST 插件目录自带的那份相同，所以 `.js` 文件按 CommonJS 加载。
- **加载规则**：文件夹按 `package.json` 的 `main`，否则依次找 `index.js`、`index.cjs`、`index.mjs`。模块导出 `info`（`id`、`name`、`description` 都必须是字符串，`id` 只能含小写字母、数字、`_`、`-`，不能重复）和 `init(router)`，可选 `exit()`；也可以放在 `default` 导出里。
- **接口**：`init` 收到 express 4 的 `Router`，注册的路由挂在 `/api/plugins/<id>` 下。请求先经过与 ST 相同的 JSON 和 urlencoded（`extended`）解析，上限 500 MB；`request.user` 为 `{ profile, directories }`，`profile` 是 ST 的默认用户 `default-user`，`directories` 的键与 ST 的 `getUserDirectories` 相同，指向 `data/library` 下对应的目录（`extensions`、`vectors`、`backups` 指向 `data/` 下 myTavern 自己的目录）。
- **更新**：`enableServerPluginsAutoUpdate`（默认开启）时，启动加载前对每个是 Git 仓库根目录的插件文件夹 fetch，落后于上游就 pull。需要本机装有 Git。
- **退出**：按 Ctrl+C 或收到结束信号时，先等所有插件的 `exit()` 执行完再退出。
- **查看**：「管理扩展」窗口的「服务器插件」一栏列出每个插件的加载状态、路由位置和加载失败的原因（筛选「有问题的扩展」只看失败的）；加载日志也打印在终端里。
- AI 工具调用期间请求插件接口会先询问，见 [权限](agent.md#权限)。

插件能 `import`／`require` Node 内置模块、自己的依赖和 myTavern 的依赖（含 express 4 与 `punycode`），但不能导入 ST 自己的源码文件（`../../src/…`）。

## 实现位置

- 发现、Git 安装／更新／删除、ST 模块垫片：`src/server/extensions.ts`
- 服务器插件：`src/server/plugins.ts`，在 `src/server/index.ts` 里挂到 `/api/plugins/*`
- 页面端加载与内置扩展：`src/web/st/extensions.ts`；manifest 规则：`src/core/st/extensions.ts`
- 对 ST 模块导出的映射：`src/web/st/st-modules.ts`
- 管理窗口：`src/web/ui/extensions.tsx`
