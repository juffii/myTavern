# 向量存储

内置扩展「向量存储」移植自 ST 的 Vector Storage，设置沿用 ST 的 `extension_settings.vectors`，在扩展抽屉里配置。

- **聊天向量化**：打开的聊天的每条消息（可先摘要）在聊天变化后于后台嵌入，集合以聊天文件命名；「全部向量化」一次处理整个聊天并显示进度。生成前以最近几条消息为查询，把保留区之外最相似的旧消息从本次请求的聊天记录中取出，按模板插入主提示词前后或聊天中指定深度。聊天文件本身不变；同一轮的工具步骤、重生成复用同一查询结果，请求前缀保持一致。
- **文件**：开启「为文件启用」后，[数据库](data-bank.md)里启用的文件和消息附件各自嵌入为一个集合（`file_<地址的哈希>`），超过大小阈值的文件按块大小和重叠比例切块。生成前，与最近消息最相似的数据库片段按模板插入（位置、深度和身份单独设置）；超过阈值的消息附件在本次请求中只保留最相似的几块。「全部文件向量化」「清除文件向量」处理数据库和当前聊天的附件；开启文件向量化时，删除附件会清除它的集合。可选只按自定义分隔符分块、处理前翻译成英文（需要提供 `translate` 的扩展）。
- **世界书**：状态设为「🔗 向量化」的条目（或开启后的全部条目）按世界书分别嵌入，与最近消息最相似的条目在本次生成中强制激活，关键词规则照常生效。扩展发出的 `WORLDINFO_FORCE_ACTIVATE` 事件也会生效。
- **来源**：自定义 OpenAI 兼容接口、OpenAI、SiliconFlow、OpenRouter、Google AI Studio、Cohere、Mistral、TogetherAI、Nomic、Electron Hub、Chutes、NanoGPT、Ollama、llama.cpp、vLLM，以及本地 Transformers（ST 使用的 transformers.js，模型为 ST 的默认 `Xenova/all-mpnet-base-v2`，首次使用时下载到 `data/_cache`；ST 已下载的模型直接复用）。API Key 只存在服务端：可在面板里单独保存，未保存时使用 API 连接里同一服务商的密钥。
- **存储**：服务端提供与 ST 相同的 `/api/vector/*` 接口，索引在 `data/vectors/<来源>/<集合>/<模型>/index.json`，与 ST 的 vectra 格式相同。更换来源或模型后索引分开保存，需要重新向量化。开启聊天向量化时，删除聊天会一并清除它的索引。
- **摘要来源**：「主 API」使用当前聊天连接；「自定义连接」像上下文压缩的自定义 API 一样单独填写来源、接口地址、密钥、模型、提示词后处理和最大回复 tokens（可获取模型列表、测试连接），密钥存在扩展设置里随请求发给服务端，请求在使用统计中记为「向量存储摘要」。不支持 ST 的 Extras 和 WebLLM。
- **斜杠命令**：`/vector-threshold`、`/vector-query`、`/vector-max-entries`、`/vector-chats-state`、`/vector-worldinfo-state`、`/vector-files-state`，以及数据库的 `/db-ingest`、`/db-purge`、`/db-search`（`return=chunks` 返回片段文字，否则返回匹配文件的地址）。

## 实现位置

- 页面逻辑（向量化、检索插入、世界书激活、命令）：`src/web/st/vectors.ts`
- `/api/vector/*` 与各来源的嵌入请求：`src/server/vectors.ts`
- 设置面板：`src/web/ui/vectors.tsx`
