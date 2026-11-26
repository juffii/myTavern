# 数据库（Data Bank）

内置扩展「Data Bank (Chat Attachments)」移植自 ST 的数据库与文件附件，界面、命令和存储方式与 ST 相同。

- **三个范围**：全局附件存在 `extension_settings.attachments`，角色附件存在 `extension_settings.character_attachments[角色头像文件名]`，聊天附件存在聊天元数据的 `attachments`；停用的附件记在 `extension_settings.disabled_attachments`。文件本身在 `data/library/user/files/`，地址形如 `/user/files/<时间>_<哈希>.txt`。
- **打开**：魔杖菜单的「打开数据库」或 `/db`。管理窗口可上传、新建文本（记事本）、从网页／YouTube 字幕／Fandom／MediaWiki 抓取、编辑、改名、移动到其他范围、启用／停用、删除，可搜索、排序和批量操作。
- **文件类型**：纯文本直接保存；PDF（pdf.js）、HTML（Readability 提取正文）、Markdown、EPUB 先转成文本再保存。Word／Excel／PowerPoint 需要 ST 的 `office` 服务器插件（见 [服务器插件](extensions.md#服务器插件)）。
- **消息附件**：输入框旁的附件按钮把文件附在要发送的消息上，生成时文件的文字放在该消息前面。
- **进入提示词**：数据库本身不进提示词，由 [向量存储](vectors.md) 开启「为文件启用」后检索相关片段插入。
- **斜杠命令**：`/db`、`/db-list`、`/db-get`、`/db-add`、`/db-update`、`/db-disable`、`/db-enable`、`/db-delete`（别名 `databank-…`、`data-bank-…`）；开启向量存储时另有 `/db-ingest`、`/db-purge`、`/db-search`。
- **扩展接口**：`scripts/chats.js` 的 `getDataBankAttachments`、`getDataBankAttachmentsForSource`、`uploadFileAttachmentToServer`、`getFileAttachment`、`deleteAttachment`、`registerFileConverter` 等，`getContext().registerDataBankScraper`，以及 `scripts/scrapers.js`、`scripts/dragdrop.js`。删除附件时发出 `FILE_ATTACHMENT_DELETED`（文件地址）。
- **服务端**：`/api/files/upload`（拒绝 ST 列出的不安全扩展名，如 `.js`、`.exe`、`.html`）、`/api/files/delete`、`/api/files/verify`（检查附件文件是否还在）、`/api/files/sanitize-filename`，与 ST 相同。删除角色时它的附件一并删除，角色改名时附件跟着迁移。

## 实现位置

- 数据库与文件附件（ST `chats.js` 的相应部分）：`src/web/st/data-bank.ts`
- 魔杖菜单、`/db…` 命令、角色删除与改名的处理（ST `extensions/attachments`）：`src/web/st/attachments.ts`，模板在 `public/scripts/extensions/attachments/`
- 文件转文本：`src/web/st/file-converters.ts`；抓取器：`src/web/st/scrapers.ts`；拖放：`src/web/st/dragdrop.ts`
- `/api/files/*`：`src/server/index.ts`
