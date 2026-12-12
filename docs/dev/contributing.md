# 参与开发

本页面向想修改 myTavern 代码或文档的贡献者：开发环境的要求、如何启动开发服务器、源码目录的布局、测试和构建、从 SillyTavern 同步文件的方式、文档站点的构建，以及许可证和反馈渠道。

## 环境要求

- Node.js 20 或更高版本。
- Git：安装第三方扩展和服务器插件的自动更新需要它。
- 基于 Chromium 的浏览器（Chrome、Edge 或 Chromium）：只在运行浏览器测试时需要。

克隆仓库后在项目根目录运行 `npm install` 安装依赖。用于本地向量计算的 `sillytavern-transformers` 是可选依赖，安装失败不影响其他功能。

## 开发运行

```
npm run dev
```

这条命令同时启动两个进程：

- 服务器：`tsx watch src/server/index.ts`，默认监听 `127.0.0.1:8100`（端口取自 `config.json` 的 `port`，或环境变量 `MYTAVERN_PORT`）。修改 `src/server` 下的文件后自动重启。
- 页面：Vite 开发服务器，端口 5173，支持热更新。它把 `/api/`、`/scripts/`、`/script.js`、`/lib.js`、`/characters/`、`/backgrounds/`、`/User Avatars/`、`/user/images/`、`/user/files/`、`/thumbnail`、`/csrf-token` 和 `/version` 转发给 8100 端口的服务器。

开发时在浏览器中打开 `http://localhost:5173`。第一次启动时如果没有 `config.json`，服务器会按默认值写一份。

`npm start` 只启动服务器，由它在 8100 端口提供 `dist/web` 中构建好的页面，这是 `Start.bat` 使用的方式。`Start.bat` 先运行 `scripts/prepare.mjs`：`package.json` 或 `package-lock.json` 变化时重新安装依赖，源码变化时重新构建，变化按内容哈希判断。

服务器也读取以下环境变量，测试和调试时常用：

| 环境变量 | 作用 |
|---|---|
| `MYTAVERN_PORT` | 服务器端口；`0` 表示随机端口 |
| `MYTAVERN_DATA_DIR` | myTavern 的数据目录，默认 `data` |
| `ST_DATA_DIR` | SillyTavern 用户数据目录，例如 `.../SillyTavern/data/default-user` |
| `MYTAVERN_LOG` | 生成日志：`summary`、`full` 或 `off` |
| `MYTAVERN_AUTH` | 设为 `off` 时忽略 `config.json` 中的访问密码 |
| `MYTAVERN_ALLOW_SHELL` | 设为 `1` 时允许 AI 工具在本机运行命令 |
| `MYTAVERN_SERVER_PLUGINS` | 设为 `1` 时加载服务器插件 |
| `MYTAVERN_LAZY_CHARACTERS` | `1` 或 `0`，覆盖 `performance.lazyLoadCharacters` |

## 目录结构

| 目录 | 内容 |
|---|---|
| `src/core` | 与运行环境无关的核心逻辑：提示词组装、世界书扫描、宏、正则、STscript 解析器、快速回复、智能体循环与权限、连接来源定义、上下文用量与定价 |
| `src/server` | 服务器（Hono）：数据目录与 SillyTavern 数据的读写、SillyTavern 兼容接口、各模型服务的转发、扩展与服务器插件、向量、图像生成、表情图片，以及智能体工具用到的文件、命令和预览接口。`src/server/st` 存放从 SillyTavern 同步来的文件 |
| `src/web` | 页面：`ui` 是 React 界面；`st` 是 SillyTavern 兼容层（`getContext`、模块、事件、斜杠命令、内置扩展等）；`locales` 是 SillyTavern 的语言文件，`strings` 是 myTavern 自己的界面文字；`styles` 是 SillyTavern 的样式表 |
| `public` | 在 SillyTavern 地址上提供的静态文件：内置扩展的模板与脚本、图片、声音 |
| `examples/lyra` | 内置助手 Lyra 的源码：角色卡、文档世界书、预设和工具脚本，由 `examples/lyra/build.ts` 构建 |
| `scripts` | 开发脚本：从 SillyTavern 同步、启动前准备、批量运行浏览器测试、`mt-eval` 等 |
| `tests` | 单元测试（`*.test.ts`）和 `tests/browser` 中的浏览器测试 |
| `docs` | 本文档站点（VitePress） |

myTavern 不依赖 SillyTavern 运行，仓库里也不放 SillyTavern 的副本：取自 SillyTavern 的代码移植到 myTavern 自己的目录，或使用对应版本的 npm 包。

## 测试

```
npm test
npm run typecheck
```

`npm test` 用 Vitest 运行 `tests/**/*.test.ts`；`npm run typecheck` 用 TypeScript 检查整个项目的类型。

浏览器测试启动真实的服务器和无头浏览器，逐项检查页面行为：

```
npm run test:browser:all
npm run test:browser:all -- smoke extensions
```

`test:browser:all` 先构建 `dist/web`，再并行运行 `tests/browser` 下的全部测试，或只运行参数中列出的测试。每个测试使用自己的数据目录（在 `data/browser-*` 下准备测试用的角色卡、世界书和预设）和随机端口，互不干扰。单个测试超过 240 秒视为失败，可以用环境变量 `BROWSER_TEST_TIMEOUT`（秒）调整。`package.json` 中的 `test:browser:<名称>` 单独运行某个测试，它们使用现有的构建，所以先运行 `npm run build`。

浏览器测试需要 Chrome 或 Edge 安装在默认位置，或用环境变量 `BROWSER_EXECUTABLE` 指向一个 Chromium 内核的浏览器。依赖酒馆助手和提示词模板的测试（例如 `upstream-extensions`）会从一个 SillyTavern 安装中复制这两个扩展：用 `ST_EXTENSIONS_DIR` 指向含有 `JS-Slash-Runner` 和 `ST-Prompt-Template` 的扩展文件夹，默认查找 myTavern 旁边的 `SillyTavern/data/default-user/extensions`；找不到时这些测试会跳过。

## 构建

```
npm run build
```

构建分两步：Vite 把页面构建到 `dist/web`，并在 `mt-assets` 里为每个脚本和样式表另存一份 brotli（`.br`）和 gzip（`.gz`）压缩好的文件，服务器按浏览器支持的压缩方式直接发送；`examples/lyra/build.ts --builtin` 构建 Lyra，写出 `dist/builtin/Lyra.json`，服务器启动时把它安装进数据目录。

## 从 SillyTavern 同步文件

myTavern 的兼容层跟随一个具体的 SillyTavern 版本（目前是 1.19.0）。升级时，用目标版本的 SillyTavern 文件夹运行：

```
npx tsx scripts/sync-st.ts <SillyTavern 文件夹>
```

它刷新以下内容：`src/web/styles` 中的样式表；`public/scripts/extensions` 中 Data Bank 与图像生成的 HTML 模板；`public` 中的图片、声音，以及提示词明细和密钥管理器的模板；`src/web/locales` 中 myTavern 有自己文字的语言（zh-cn、zh-tw）的 SillyTavern 语言文件；`src/server/st` 中各模块的导出名称（`modules.json`，同时记录版本号）、`lib.js`、`constants.js`、连接面板的模型列表、默认对话补全预设和 ComfyUI 默认工作流。图像生成的 `index.js` 是 myTavern 维护的副本，不由这个脚本覆盖。SillyTavern 以文件形式附带的库（jQuery、jQuery UI、toastr、select2、Font Awesome、Noto Sans）在 `package.json` 中固定为 SillyTavern 使用的版本。

STscript 命令的声明和帮助文本另由下面的脚本从 SillyTavern 源码生成，写入 `src/core/stscript-native-metadata.ts`：

```
node scripts/sync-stscript-metadata.mjs <SillyTavern 文件夹>
```

## 构建文档站点

文档在 `docs` 目录，是一个独立的 VitePress 项目：中文页面在 `docs/` 下，英文页面在 `docs/en/` 下，结构相同。

```
npm run docs:install
npm run docs:dev
npm run docs:build
npm run docs:preview
```

`docs:install` 安装文档站点自己的依赖，第一次使用前运行一次；`docs:dev` 启动带热更新的预览，`docs:build` 构建静态站点到 `docs/.vitepress/dist`，`docs:preview` 预览构建结果。

## 许可证与反馈

myTavern 以 AGPL-3.0 许可发布，许可证全文在仓库根目录的 `LICENSE` 中。取自 SillyTavern 的代码沿用 SillyTavern 的 AGPL-3.0 许可，部分文件的出处说明在 `src/core/stscript-parser.NOTICE.md` 中。

问题反馈和代码贡献请提交到 GitHub 仓库的 Issues 和 Pull Requests。提交代码前请运行 `npm test` 和 `npm run typecheck`，改动涉及页面行为时也运行相关的浏览器测试。
