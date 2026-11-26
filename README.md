# myTavern

以整个对话作为 agent 会话、兼容 SillyTavern 生态的角色扮演前端。AI 可以在回复中调用工具，工具调用和结果都留在聊天记录里；角色卡、世界书、预设、正则和快速回复都能直接使用，酒馆助手、提示词模板等 ST 第三方扩展与在 ST 里一样从 Git 安装。

## 与 SillyTavern 的关系

myTavern 独立运行，不需要安装 SillyTavern。本机装有 ST 时，可以直接使用它的数据：

- **角色卡、世界书、预设**：直接显示本机 ST 中的文件，只读。在 myTavern 里修改时，会在自己的库（`data/library`）里另存一份，同名时优先使用这份副本，ST 的原文件保持不变；删除或改名只在 myTavern 里隐藏 ST 的文件。
- **聊天、群组、用户角色头像、背景、快速回复、主题**：都归 myTavern 自己，包括和 ST 角色的聊天。
- **设置与密钥**：首次启动时从 ST 复制一份（连接、预设选择、用户角色、世界书设置、全局正则、扩展设置等），之后两边各自独立。myTavern 不会写入 ST 的 `settings.json`，需要时可在「用户设置 → 重新从 SillyTavern 导入设置」。

## 启动

需要 Node.js 20+。

```bash
npm install
npm run dev        # 开发模式：http://localhost:5173
# 或
npm run build && npm start   # 单进程：http://127.0.0.1:8100
```

Windows 下也可以直接双击 `Start.bat`。

首次启动会生成 `config.json`，修改后重启生效：

| 字段 | 说明 |
|---|---|
| `stDataDir` | 可选，SillyTavern 用户数据目录，如 `D:/SillyTavern/data/default-user`（会自动探测） |
| `port` / `host` | 服务端口，默认 `8100` / `127.0.0.1` |
| `auth` | 访问密码 `{ "username": "...", "password": "..." }`，设置后界面与 API 都需登录；`host` 不是本机地址时必须设置。见 [从其他设备访问](docs/remote-access.md) |
| `dataDir` | myTavern 自己的数据，默认 `./data` |
| `allowShell` | 允许 AI 工具在本机运行命令，默认关闭。见 [工具与权限](docs/agent.md#本机命令与工作区) |
| `enableServerPlugins` | 加载 `data/plugins` 里的 SillyTavern 服务器插件，默认关闭。见 [扩展](docs/extensions.md#服务器插件) |
| `enableServerPluginsAutoUpdate` | 加载前用 Git 更新服务器插件，默认开启 |
| `allowKeysExposure` | 允许脚本和扩展读出已保存密钥的明文（`/secret-*` 命令、`findSecret`），与 ST 同名设置相同，默认关闭 |
| `shellPath` | 运行命令所用的 shell，默认 Git Bash（Windows）或 bash |
| `logGenerations` | 终端里的生成日志：`summary`（每次一行，完整内容写入 `data/logs/generations`）、`full`、`off` |

## 功能

| 功能 | 文档 |
|---|---|
| API 连接：连接配置、密钥、反向代理、模拟连接 | [connections.md](docs/connections.md) |
| 聊天：临时聊天、分支、编辑与重新生成、群聊、备份 | [chats.md](docs/chats.md) |
| Prompt 组装：预设与世界书的深度、身份、生命周期，每轮快照 | [prompt.md](docs/prompt.md) |
| 工具与权限：智能体面板、注册工具、权限审批、撤销工具改动、本机命令、工具的标签页 | [agent.md](docs/agent.md) |
| 扩展：内置扩展、安装第三方扩展、加载规则 | [extensions.md](docs/extensions.md) |
| 角色表情 | [expressions.md](docs/expressions.md) |
| 向量存储 | [vectors.md](docs/vectors.md) |
| 数据库（Data Bank）与文件附件 | [data-bank.md](docs/data-bank.md) |
| 图像生成 | [image-generation.md](docs/image-generation.md) |
| 上下文管理：上下文占用、使用统计与定价、上下文压缩 | [context-manager.md](docs/context-manager.md) |
| 提示词缓存：命中预测、缓存模式、规则维护 | [prompt-caching.md](docs/prompt-caching.md) |
| 助手 Lyra（内置角色） | [lyra.md](docs/lyra.md) |
| 兼容范围与已知限制 | [compatibility.md](docs/compatibility.md) |

## 开发

```bash
npm test            # 单元测试 + 本机 ST 数据集成测试（找不到 ST 目录时跳过）
npm run typecheck
npm run build
```

目录结构、浏览器测试和维护脚本见 [development.md](docs/development.md)。

## 许可

ST 兼容层参照 SillyTavern（AGPL-3.0）实现，`src/web/st/function-sandbox.ts` 取自 ST-Prompt-Template（AGPL-3.0）；`src/web/styles/`、`src/web/locales/`、`src/server/st/`、`public/img/`、`public/sounds/` 中由 `scripts/sync-st.ts` 写入的文件取自 SillyTavern。分发 myTavern 时需遵守这些许可证。
