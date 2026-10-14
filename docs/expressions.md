# 角色表情（Character Expressions）

内置扩展，入口在「扩展程序 → 角色表情」，可在「管理扩展」停用。参考 [SillyTavern Character Expressions](https://docs.sillytavern.app/extensions/expression-images/) 的表情标签、图片命名与文件夹覆盖方式。

- 打开角色聊天后，上传单张图片，或批量导入图片 / ZIP。支持 PNG、JPEG、WebP、GIF、AVIF；ZIP 的图片须在根目录，按 `joy.png`、`joy-1.webp`、`joy.expressive.gif` 命名。单图上限 20 MB，ZIP 上传及解压总量上限 100 MB / 300 张。
- 默认手动模式，点击图片即可切换；选择「主 API」后，每次回复完成（包括编辑、切换候选回复）会单独发送最新角色消息和识别提示词，不写入聊天，也不执行工具。会产生额外 API 用量，失败时显示原因并使用回退表情。切换聊天、手动选择时会取消旧识别请求。
- 支持 28 个标准标签、自定义标签、多图随机与避免重复、无图隐藏 / Emoji / 指定表情回退，以及左右位置和图片宽度。群聊跟随最近发言的角色显示一张立绘，手机使用较小的浮动立绘。
- 默认按角色显示名称查找图片集。SillyTavern 的 `characters/<角色名>/` 可直接读取；首次编辑时复制到 myTavern 的 `data/library/characters/<图片集>/`，后续修改与删除只影响自己的副本。同名角色可通过文件夹覆盖选择不同图片集。

## 斜杠命令

`/expression-set joy`、`/expression-set type=sprite joy-1`、`/expression-set #reset`、`/expression-fallback #emoji`、`/expression-last`、`/expression-list`、`/expression-classify 文本`。`/costume Alice/casual` 切换图片集，`/costume \\casual` 使用角色子目录，空的 `/costume` 恢复默认。

## 未实现

目前提供手动和主 API 识别；不包含 ST 的 Local / Extras / WebLLM 分类后端、流式中途识别或群聊多角色 VN 排列。

## 实现位置

- 页面逻辑与斜杠命令：`src/web/st/expressions.ts`；标签：`src/core/expressions.ts`
- 图片集存储与上传：`src/server/sprites.ts`
- 设置面板：`src/web/ui/expressions.tsx`
