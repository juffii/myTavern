# 开发

## 目录结构

```
src/core/          与运行环境无关的引擎
  session.ts       一个打开的聊天：按 ST 的事件顺序运行 assemble → layout → agent 循环
  prompt/          prompt 组装、布局（深度、生命周期）、后处理
  worldinfo/       世界书扫描
  agent/           agent 循环、工具注册、权限、工具改动的记录与撤销
  llm/             连接配置、服务商识别、消息格式
  context/         上下文管理：压缩、缓存规则、使用统计、定价
  st/              ST 格式：角色卡、聊天、历史、类型
  macros/          宏
  stscript-*.ts    STscript 解析与命令元数据
src/server/        Hono 服务
  index.ts         路由；在 ST 的路径上提供扩展导入的 ST 模块
  stdata.ts        ST 格式的用户数据目录读写
  library.ts       myTavern 的库：ST 的角色卡、世界书、预设只读叠加在下层
  settings.ts      myTavern 设置与密钥
  llm/             LLM 代理：OpenAI 兼容 / Anthropic / Gemini / 模拟
  shell.ts         本机命令与工作区
  extensions.ts    第三方扩展的发现与 Git 安装／更新／删除
  st/              取自所跟随 ST 版本的文件：模块导出名、lib.js、constants.js、模型列表
  vectors.ts、sprites.ts、usage.ts、pricing.ts、tokenizers.ts、backups.ts …
src/web/st/        ST 兼容层：页面状态、事件、消息渲染、斜杠命令、SillyTavern.getContext、
                   快速回复、主题、权限、工具的标签页
src/web/styles/    ST 的页面样式（index.ts 按 ST 的顺序引入）
src/web/locales/   ST 的语言文件
src/web/ui/        React 面板（以 portal 渲染进 index.html 里 ST 结构的抽屉）和页面外壳
src/web/strings/   ST 语言文件里没有的界面文字
examples/lyra/     内置助手 Lyra，npm run build 时一并构建，见 lyra.md
scripts/           开发与维护脚本
tests/             单元测试、本机 ST 数据的只读集成测试、浏览器测试
```

移植自 ST 的代码在 `src/core/stscript-parser.NOTICE.md` 里注明出处。

## 测试

```bash
npm test                       # 单元测试 + 本机 ST 数据集成测试（找不到 ST 目录时跳过）
npm run typecheck
npm run build
npm run test:browser:all       # 先构建，再并行运行全部浏览器测试
npm run test:browser:all -- regex vectors   # 只运行指定的几个
```

浏览器测试在 `tests/browser/`，每个测试使用独立的测试目录（`tests/browser/prepare.ts` 生成测试用的角色卡、世界书和预设）和随机端口，加载 `dist/`。需要本机装有 Chrome 或 Edge，或设置 `BROWSER_EXECUTABLE`。`test:browser:all` 里单个测试最多运行 4 分钟（`BROWSER_TEST_TIMEOUT`，单位秒），超时算失败，它的服务器和浏览器一并结束。也可以单独运行，例如 `node --import tsx tests/browser/cache.mjs`；常用的几个有 npm 脚本：

| 脚本 | 覆盖内容 |
|---|---|
| `test:browser` | 冒烟测试 |
| `test:browser:api` | 连接配置、密钥、代理、取消、状态与手机布局 |
| `test:browser:regex` | 正则界面、持久化、ST 样式和手机布局 |
| `test:browser:qr` | 快速回复编辑、绑定、自动执行、脚本、导入导出、失败恢复和手机布局 |
| `test:browser:vectors` | 全部向量化、聊天检索插入、世界书向量激活、统计标记 |
| `test:browser:extensions`、`:pricing`、`:stscript` | 扩展管理、定价、STscript |
| `test:browser:stwire` | ST 生成请求线上格式：`window.fetch` 补丁型扩展能改写主对话生成 |
| `test:browser:appfetch` | 补丁扩展能看到 app 自己的 API 请求；权限守卫不拦它们，聊天保存照常落盘 |
| `test:browser:stapi` | 扩展直调 ST 生成接口：流式文本、工具调用、自带地址与消息部件 |
| `test:browser:streaming` | `streamingProcessor`：状态、`generator` 消费、abort 停止生成 |
| `test:browser:stcontext` | `getContext()` 键位与所跟随 ST 版本的 135 个键对齐 |
| `test:browser:stmodules` | ST 模块导出的实现覆盖（utils、script、variables、group-chats） |
| `test:browser:stevents` | `PRESET_CHANGED` / `PERSONA_CHANGED` / 连接与推理事件按 ST 的参数派发 |
| `test:browser:steventsgroup` | 群聊、面板重置、预设改名事件按 ST 的参数派发 |
| `test:browser:steventsui` | 人格改名、预设导出的 ST 事件载荷 |
| `test:browser:stwi` | `WORLDINFO_SCAN_DONE` 的扫描载荷形状 |
| `test:browser:stwiwrite` | 监听器增删扫描条目会改变本次 prompt |
| `test:browser:stpresetbefore` | `OAI_PRESET_CHANGED_BEFORE` 可改预设并回写 |
| `test:browser:stdupe` | 复制角色时的 `CHARACTER_DUPLICATED` 载荷 |
| `test:browser:steventsextra` | 群聊问候语可替换、脚本密钥事件 |
| `test:browser:stparity` | 社区扩展用到的 ST 导出：宏注册表、`checkWorldInfo`、itemized prompts、AccountStorage、PromptManager 等 |
| `test:browser:serverplugins` | 服务器插件：默认关闭、ST 的加载规则、路由与请求解析、`request.user`、管理窗口列表 |
| `test:browser:databank` | 数据库：上传、`/db` 命令、管理窗口、文件接口、向量检索插入数据库片段和附件片段 |
| `test:browser:imagegen` | 图像生成：设置与魔杖按钮、`/imagine` 经 `/api/sd` 出图并发到聊天、`GenerateImage` 工具、密钥管理 |
| `test:browser:upstream` | 上游酒馆助手与提示词模板作为第三方扩展：酒馆助手接口、`generate`（流式与非流式）与 `generateRaw`、聊天中的模板、全局正则列表、回复的提示词构成窗口；`characters` 与预设列表是完整数据，酒馆助手改未打开的角色卡和未使用的预设不丢字段。从本机 SillyTavern 的扩展目录复制（`ST_EXTENSIONS_DIR`，默认是与 myTavern 同级的 `SillyTavern` 文件夹），没有时跳过；`test:browser` 里的 Lyra 测试（`lyra`）同样需要它们 |
| `test:browser:spreset` | SPreset `FinalRequestProcessing`：信任的预设改写最终请求 |
| `test:browser:spresetout` | SPreset `OutputPreprocessing`：流式改写与 hold |
| `test:browser:spresetconsume` | SPreset `consumeToolCalls`：工具调用格式化成正文 |
| `test:browser:spresetsquash` | SPreset `ChatSquash`：历史合并、前后缀与后处理脚本 |
| `test:browser:spresetinject` | SPreset `MessageInjections`：合成工具回合注入 |
| `test:browser:meow` | 真实社区预设 Meowssiah 1.9.12 的 SPreset 链路端到端 |

其余测试：`approval`（权限审批）、`rollback`（撤销工具改动）、`lyra`（Lyra 在真实页面中的工具与试玩）、`cache`（缓存识别、模式、规则表、来源检查）、`compress-step`、`expressions`、`prompt-manager`、`temporary-chat`、`worldinfo-trace`（世界书激活追踪）、`change-list`（改动清单）、`startup-perf`（大量角色卡与预设时的启动耗时、启动数据大小和卡片缓存；`PERF_CARDS`、`PERF_PRESETS` 调整数量）、`token-perf`（长聊天、大上下文时发送与刷新后发送的主线程占用，计数与服务端一致；`TOKEN_PERF_TOKENIZER`、`TOKEN_PERF_CONTEXT` 调整）。

## 脚本

| 命令 | 作用 |
|---|---|
| `npx tsx scripts/dump-prompt.ts "角色.png" "预设名"` | 打印某个角色的完整 prompt（直接读取 `ST_DATA_DIR` 指向的 ST 数据目录） |
| `npx tsx scripts/check-cache-rules.ts` | 检查缓存规则的官方文档变化，见 [prompt-caching.md](prompt-caching.md#规则维护) |
| `node --import tsx scripts/update-model-pricing.ts` | 刷新离线模型价格目录 |
| `npx tsx scripts/check-tokenizers.ts <ST 目录>` | 将各 tokenizer 与 ST 安装中的 tiktoken 和模型文件对比 |
| `npx tsx scripts/sync-st.ts <ST 目录>` | 从 ST 同步样式、图片与提示音、语言文件、模块导出名、`lib.js`、`constants.js` 和模型列表，见下文 |
| `node scripts/sync-stscript-metadata.mjs <ST 目录>` | 从 ST 源码同步 STscript 命令元数据 |
| `scripts/bin/mt-eval` | 在无头浏览器的 myTavern 页面里运行代码，见 [agent.md](agent.md#mt-eval) |
| `npx tsx examples/lyra/build.ts [--builtin] [--install]` | 构建 Lyra，见 [lyra.md](lyra.md) |

## 跟进 SillyTavern 版本

myTavern 运行时不读取 SillyTavern 的安装，页面用到的 ST 文件取自一个固定的 ST 版本（记录在 `src/server/st/modules.json` 的 `version`）：

- `scripts/sync-st.ts` 写入：`src/web/styles/` 里 ST 的样式（`index.ts` 除外）、`public/img/`、`public/sounds/`、`src/web/locales/`、`src/web/st/select2-search-placeholder.js`，以及 `src/server/st/` 里的 `modules.json`、`lib.js`、`constants.js`、`models.json`。
- ST 以文件形式附带的库使用同一版本的 npm 包：jQuery、jQuery UI、jquery.transit、Touch Punch（RWAP）、toastr、select2、toolcool-color-picker、Font Awesome，字体用 `@fontsource/noto-sans` 和 `@fontsource/noto-sans-mono`。
- `/lib.js` 由服务端在首次请求时用 esbuild 打包 `src/server/st/lib.js`（ST 启动时用 webpack 打包同一文件），其中的库是 `package.json` 的依赖。
- ST 随源码附带的 tokenizer 文件在首次用到时从 GitHub 上该版本的 ST 下载到 `data/_cache/tokenizers/`。

跟进新版本时，用新版 ST 运行 `sync-st.ts` 和 `sync-stscript-metadata.mjs`，按 ST 的 `package.json` 更新上述 npm 包，并核对 `src/web/styles/index.ts` 的引入顺序与 ST 的 `index.html` 一致。

## 环境变量

`config.json` 的大部分字段可用环境变量覆盖，浏览器测试就是这样启动自己的服务：

| 变量 | 作用 |
|---|---|
| `ST_DATA_DIR` | ST 用户数据目录 |
| `MYTAVERN_DATA_DIR` | myTavern 数据目录 |
| `MYTAVERN_PORT` | 端口（`0` 为随机） |
| `MYTAVERN_AUTH=off` | 忽略 `config.json` 的访问密码 |
| `MYTAVERN_ALLOW_SHELL=1` | 允许本机命令 |
| `MYTAVERN_LOG` | 生成日志模式：`summary` / `full` / `off` |

## 数据目录

`data/`（`config.json` 的 `dataDir`）：

| 路径 | 内容 |
|---|---|
| `library/` | myTavern 的库，结构与 ST 用户目录相同：角色卡、世界书、预设的副本，聊天、群组、头像、背景、表情图片集等；`hidden.json` 记录在 myTavern 里删除或改名的 ST 文件 |
| `settings.json`、`secrets.json`、`script-secrets.json` | 设置和密钥 |
| `extensions/` | 第三方扩展 |
| `backups/` | 聊天等文件覆盖前的备份，保留 7 天 |
| `usage/`、`model-pricing.json`、`models-dev.json` | 使用统计与定价 |
| `cache-rule-checks.json` | 缓存规则来源的检查结果 |
| `vectors/` | 向量索引 |
| `workspace/` | AI 工具的工作区 |
| `logs/generations/` | 每次生成的完整 prompt 与回复 |
| `_cache/` | 下载的 tokenizer、缩略图等缓存 |
