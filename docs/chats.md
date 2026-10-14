# 聊天

整个聊天是一份持续保存的 agent 会话：AI 的回复可以调用工具，调用和结果留在聊天记录里，AI 看到结果后接着写，直到不再调用工具为止。Prompt 如何组装见 [prompt.md](prompt.md)，工具见 [agent.md](agent.md)。

## 临时聊天

在欢迎页直接发送消息、点击「临时聊天」，或输入 `/tempchat`，即可使用当前连接、预设、用户角色和全局世界书与 Assistant 对话，无需选择角色卡。聊天菜单里也有「临时聊天」入口。

临时聊天不写入聊天存档，也不出现在最近聊天列表；关闭、切换角色或刷新页面后会清空。「新聊天」可以清空并重新开始临时对话。通过输入框上方的「导出 / 导入」可以下载 JSONL / TXT，或导入 JSONL 继续临时对话。临时聊天不支持检查点或分支。生成日志仍按 `logGenerations` 设置记录。

## 编辑、重新生成与分支

- 编辑旧 user 消息只修改正文，不自动重生成、删除后续消息或执行旧工具。
- 消息菜单有「分支」和「检查点」，与 ST 相同：分支把聊天截至该消息另存一份并打开；检查点另存一份命名的副本，留在当前聊天，消息上留下打开它的链接。
- swipe 选择对应候选的工具链，continue 保留当前候选历史。
- 重新生成、swipe、删除消息和分支时，可以撤销被丢弃消息里的工具对角色卡、世界书、预设和聊天变量的改动，见 [撤销工具改动](agent.md#撤销工具改动)。

## 群聊

支持 ST 的群组和群聊，成员激活规则移植自 ST 的 `group-chats.js`：自然、列表、手动、轮流四种激活策略，禁用成员，自言自语开关，点名和健谈度，角色卡拼接模式，以及 `/go`、`/member-*` 命令。群组和群聊存在 myTavern 自己的数据目录里。

## 存储与备份

- 聊天仍为 ST 的 JSONL 格式：工具记录在 `extra.tool_invocations`，附件和归属在 `extra.mytavern`。原 ST 可以读取这些文件，但不实现 myTavern 的世界书附件及位置语义。
- 聊天存在 `data/library/` 下，目录结构与 ST 用户目录相同（`chats/`、`group chats/`），每次覆盖前备份到 `data/backups/`，备份保留 7 天。
- 导出角色卡时会把绑定的世界书嵌入卡中。

## 实现位置

- 打开聊天、临时聊天、分支与检查点：`src/web/store.ts`（`openTemporaryChat`、`chatActions`）
- 生成与消息：`src/core/session.ts`
- 群聊：`src/web/st/groups.ts`（成员激活、角色卡拼接、逐个生成）、`src/web/ui/groups.tsx`（群组面板），服务端路由 `/api/groups*` 在 `src/server/index.ts`
- 存储：`src/server/stdata.ts`（ST 格式读写，含群组）、`src/server/library.ts`（ST 只读叠加）、`src/server/backups.ts`（备份保留）
