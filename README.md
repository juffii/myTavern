# myTavern

以整个对话作为 agent 会话、兼容 SillyTavern 生态的角色扮演前端。直接读写 SillyTavern 的数据目录：角色卡、世界书、预设、聊天记录都是原文件，两边可以交替使用。

## 启动

需要 Node.js 20+。

```bash
npm install
npm run dev        # 开发模式：http://localhost:5173
# 或
npm run build && npm start   # 单进程：http://127.0.0.1:8100
```

Windows 下也可以直接双击 `Start.bat`。需要本机装有 SillyTavern（界面样式与库从它的 `public/` 目录加载）。

首次启动会生成 `config.json`：

| 字段 | 说明 |
|---|---|
| `stDataDir` | SillyTavern 用户数据目录，如 `D:/sillytavern/SillyTavern/data/default-user`（会自动探测） |
| `port` / `host` | 服务端口，默认 `8100` / `127.0.0.1` |
| `auth` | 访问密码 `{ "username": "...", "password": "..." }`，设置后界面与 API 都需登录；`host` 不是本机地址时必须设置 |
| `dataDir` | myTavern 自己的数据（设置、备份），默认 `./data` |

### 从其他设备访问

myTavern 运行在本机，其他设备通过浏览器访问它。先在 `config.json` 里设置 `auth`（不设密码时，监听非本机地址会拒绝启动）。

- **同一局域网**：`"host": "0.0.0.0"`，Windows 防火墙放行 8100 端口，其他设备打开 `http://<本机局域网IP>:8100`。
- **外网（推荐 Tailscale）**：本机和手机都装 [Tailscale](https://tailscale.com) 并登录同一账号，`"host": "0.0.0.0"`，用 `http://<本机的 Tailscale IP>:8100` 访问，不需要公网 IP 或端口映射。
- **外网（Cloudflare Tunnel 等内网穿透）**：`host` 保持 `127.0.0.1`，隧道指向 `http://127.0.0.1:8100`。此时公网任何人都能访问到登录页，**务必设置 `auth`** 并使用强密码。

连接配置会从 ST 导入（包括当前的 API 地址和模型），API Key 直接复用 ST 的 `secrets.json`，只在服务端读取，浏览器拿不到。设置里还有一个「模拟」连接，不消耗额度，用来离线试用。

API 面板沿用 ST 的连接配置流程：`<None>` 表示当前连接未绑定配置；编辑表单立即应用，星号表示与已记录配置不同，点「更新」记录当前内容，「重载」恢复已记录内容。创建配置会保留所选密钥，编辑时可选择需要记录的字段；首次导入也会读取 ST 的 Chat Completion 连接配置及其指定密钥。

输入的 API Key 在点「连接」后存入 myTavern，钥匙按钮用于添加、选择、重命名和删除密钥。各服务商分别记忆地址、模型和凭据，反向代理支持密码与命名预设，代理密码同样只存在服务端。自定义接口缺少模型列表时显示「状态检查已跳过」，可手动填写模型后发送测试消息。额外参数支持 JSON / YAML 请求体、请求头及请求体字段排除；后处理的「带工具／不带工具」选项会实际影响发送内容及工具注册。

## 临时聊天

在欢迎页直接发送消息、点击「临时聊天」，或输入 `/tempchat`，即可使用当前连接、预设、用户角色和全局世界书与 Assistant 对话，无需选择角色卡。聊天菜单里也有「临时聊天」入口。

临时聊天不写入聊天存档，也不出现在最近聊天列表；关闭、切换角色或刷新页面后会清空。「新聊天」可以清空并重新开始临时对话。通过输入框上方的「导出 / 导入」可以下载 JSONL / TXT，或导入 JSONL 继续临时对话。临时聊天不支持检查点或分支。生成日志仍按 `logGenerations` 设置记录。

## Prompt 与世界书

整个聊天是一份持续保存的 agent 会话。预设继续决定 Main、角色定义、World Info、Chat Examples、Chat History、历史后提示等结构；Chat History 包含完整正文、工具调用／结果及已提供的绿灯附件。没有待执行动作时等待用户输入。

预设和世界书的聊天中条目共用「深度＋身份＋生命周期」机制，不再使用锚定。预设选择「聊天中」、世界书选择「聊天历史」后显示生命周期，默认「单轮」，可选「持久」。深度按消息条数而非轮数计算：0 在本轮用户输入之后，1 在它之前，2 在前一条消息之前；超出历史长度时放在历史开头。插入位置在本轮首次生成时确定，之后不随回复或工具步骤移动，工具调用和结果组保持完整。

两种生命周期都在每轮首次参与生成时求值并保存发送内容，同一轮的工具步骤、continue、swipe、重生成复用，不重复插入。单轮内容只参与当前输入的上下文，下一次用户输入后失效；持久内容每轮新增一份，历轮快照继续留在历史里，停用条目也不会删除已存快照。条目配置或内容改动从下一轮生效。快照随聊天存档，重新载入或从旧输入建立分支时可恢复。预设的相对位置条目继续按提示词顺序、每次请求求值；作者注释、角色注释、persona 和脚本注入仍按各自规则处理。

| 内容 | 行为 |
|---|---|
| 蓝灯 | 非聊天中位置保留常驻规则；聊天中位置按深度、身份和生命周期插入 |
| 聊天中绿灯 | 关键词等条件激活后，使用与预设相同的深度和生命周期规则 |
| 其他普通绿灯 | 沿用关键词触发后附在最新真实 user 后的机制；保存首次提供的正文，再次命中复用 |
| 工具读取世界书 | 内容保留在工具结果中，核心不再复制为 system 世界书 |
| 单轮（默认） | 每轮加入一份，只保留至下一次用户输入；适合当轮状态、分析等动态内容 |
| 持久 | 每轮加入一份新内容，之前各轮的内容也保留；适合需要历史记录的信息 |
| Outlet | 保留预设／模板按名称主动取值，与普通绿灯附件分开 |
| 其他深度注入 | 作者注释、角色注释、persona 和脚本继续使用原深度语义 |

保留扫描深度、次要关键词、递归、概率、组选择及 sticky／cooldown／delay。附件不额外增加扫描楼层。裁剪只改变本次发送窗口，不删除存档，也不自动摘要；再次命中时可按预算重新选入原附件及所属消息，保持原顺序，不另存副本。

编辑旧 user 只修改正文，不自动重生成、删除后续消息或执行旧工具。另有消息菜单的显式分支功能。swipe 选择对应候选的工具链，continue 保留当前候选历史。

## 工具与脚本

核心只提供工具机制，不内置世界书检索、掷骰、剧情变量、`emit_message` 或 `wait_for_user`。普通 assistant 输出就是发言。

```js
SillyTavern.getContext().registerFunctionTool({
  name: 'echo',
  description: 'Repeat the supplied text.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
  action: ({ text }) => text,
});
```

支持 `shouldRegister`、`formatMessage`、`displayName`、`stealth` 和 `/tools-register` 等命令。每次请求重新筛选工具；历史结果不随注销消失。明确不支持原生工具的端点可退回文本协议。停止后不会启动剩余工具或后续请求，已执行的外部动作不能回滚；中断且结果未知的调用不会自动重跑。

酒馆助手变量接口用于兼容原脚本，MVU 的解析、更新和回滚继续由卡中的原 MVU 脚本负责。

## 扩展

扩展都在「扩展程序 → 管理扩展」里管理。myTavern 的扩展与 SillyTavern 的扩展相互独立：不读取 ST 的扩展目录，在 myTavern 里安装、删除也不影响 ST。

| 类别 | 说明 |
|---|---|
| 内置扩展 | myTavern 自带的移植版本：酒馆助手、提示词模板、快速回复、正则、连接管理器、向量存储，以及 myTavern 自己的上下文管理。始终存在、可停用，也代替同名的已安装扩展（按文件夹名或 manifest 的 `homePage` 仓库名识别），那些副本不会被加载 |
| 第三方扩展 | 安装在 myTavern 的 `data/extensions/`，按 manifest 的 `loading_order` 在启动时加载 `js`／`css`／`i18n` |

第三方扩展与 ST 一样从 Git 地址安装（可指定分支或标签），需要本机装有 Git：

- **安装**：克隆到 `data/extensions/<仓库名>/` 后立即加载，不必重新载入页面。只接受 HTTP／HTTPS 地址；仓库根目录没有 `manifest.json` 时安装失败，不留下文件。
- **检查更新／更新**：「检查更新」获取所有 Git 安装的扩展的远程分支，显示落后的提交数；「更新」快进到远程分支，新代码在重新载入页面后生效。
- **删除**：删除扩展文件夹，并清除它的停用记录。
- 也可以手动把扩展文件夹复制进 `data/extensions/`，这样的扩展不能更新。

启用、停用、更新或删除正在运行的扩展后，关闭管理窗口时页面会自动重新载入（与 ST 相同）。加载遵循 ST 的规则：`disabledExtensions` 停用名单、`minimum_client_version`（按本机 ST 版本比较）、`dependencies`（可依赖内置扩展）、`requires`（myTavern 没有 Extras API，声明了 Extras 模块的扩展不加载），并支持 `generate_interceptor` 和 `hooks`（`activate`、`install`、`update`、`delete`、`enable`、`disable`）。加载失败、缺少依赖等原因会显示在管理窗口里，不影响页面启动。地址加上 `?safemode` 可跳过所有第三方扩展。

扩展可以把动态世界书条目设为 `position: 4, depth: 0, role: 0`，生命周期默认单轮。需要保留历轮内容时，在现有 `mytavern` 设置中写入 `lifecycle: 'persistent'` 后保存（例如 `loadWorldInfo` → 修改条目 → `saveWorldInfo`）；显式 `lifecycle: 'turn'` 也可表示单轮。预设使用同一 `mytavern.lifecycle` 字段，位置仍使用 `injection_position: 1`、`injection_depth` 和 `role`。ST 保留自定义字段，但不实现生命周期语义。旧的输入锚定设置读取时转换为聊天中、深度 0、单轮；旧世界书「历史后」转换为深度 0，「历史前」恢复条目原有的深度值。

扩展里 `import ... from '../../../../script.js'`、`'../../../extensions.js'`、`'../../../popup.js'` 这类对 ST 模块的导入，由服务端按本机 ST 源码的导出名生成同名模块，接到 myTavern 的实现上；`chat`、`this_chid`、`name2` 等 ST 中会变化的绑定在每个事件前刷新。myTavern 没有实现的导出仍能导入，调用时在控制台警告。`/lib.js` 直接使用 ST 编译好的库包（ST 未生成时退回 myTavern 自带的几个库）。

## Character Expressions（角色表情）

内置扩展，入口在「扩展程序 → Character Expressions · 角色表情」，可在「管理扩展」停用。参考 [SillyTavern Character Expressions](https://docs.sillytavern.app/extensions/expression-images/) 的表情标签、图片命名与文件夹覆盖方式。

- 打开角色聊天后，上传单张图片，或批量导入图片 / ZIP。支持 PNG、JPEG、WebP、GIF、AVIF；ZIP 的图片须在根目录，按 `joy.png`、`joy-1.webp`、`joy.expressive.gif` 命名。单图上限 20 MB，ZIP 上传及解压总量上限 100 MB / 300 张。
- 默认手动模式，点击图片即可切换；选择「主 API」后，每次回复完成（包括编辑、切换候选回复）会单独发送最新角色消息和识别提示词，不写入聊天，也不执行工具。会产生额外 API 用量，失败时显示原因并使用回退表情。切换聊天、手动选择时会取消旧识别请求。
- 支持 28 个标准标签、自定义标签、多图随机与避免重复、无图隐藏 / Emoji / 指定表情回退，以及左右位置和图片宽度。群聊跟随最近发言的角色显示一张立绘，手机使用较小的浮动立绘。
- 默认按角色显示名称查找图片集。SillyTavern 的 `characters/<角色名>/` 可直接读取；首次编辑时复制到 myTavern 的 `data/library/characters/<图片集>/`，后续修改与删除只影响自己的副本。同名角色可通过文件夹覆盖选择不同图片集。
- 脚本：`/expression-set joy`、`/expression-set type=sprite joy-1`、`/expression-set #reset`、`/expression-fallback #emoji`、`/expression-last`、`/expression-list`、`/expression-classify 文本`。`/costume Alice/casual` 切换图片集，`/costume \\casual` 使用角色子目录，空的 `/costume` 恢复默认。

目前提供手动和主 API 识别；不包含 ST 的 Local / Extras / WebLLM 分类后端、流式中途识别或群聊多角色 VN 排列。

## 向量存储

内置扩展「向量存储」移植自 ST 的 Vector Storage，设置沿用 ST 的 `extension_settings.vectors`，在扩展抽屉里配置。

- **聊天向量化**：打开的聊天的每条消息（可先摘要）在聊天变化后于后台嵌入，集合以聊天文件命名；「全部向量化」一次处理整个聊天并显示进度。生成前以最近几条消息为查询，把保留区之外最相似的旧消息从本次请求的聊天记录中取出，按模板插入主提示词前后或聊天中指定深度。聊天文件本身不变；同一轮的工具步骤、重生成复用同一查询结果，请求前缀保持一致。
- **世界书**：状态设为「🔗 向量化」的条目（或开启后的全部条目）按世界书分别嵌入，与最近消息最相似的条目在本次生成中强制激活，关键词规则照常生效。扩展发出的 `WORLDINFO_FORCE_ACTIVATE` 事件也会生效。
- **来源**：自定义 OpenAI 兼容接口、OpenAI、SiliconFlow、OpenRouter、Google AI Studio、Cohere、Mistral、TogetherAI、Nomic、Electron Hub、Chutes、NanoGPT、Ollama、llama.cpp、vLLM，以及本地 Transformers（调用本机 ST 安装的 transformers.js，模型取自 ST `config.yaml` 的 `extensions.models.embedding`，ST 已下载的模型直接复用）。API Key 只存在服务端：可在面板里单独保存，未保存时使用 API 连接里同一服务商的密钥。
- **存储**：服务端提供与 ST 相同的 `/api/vector/*` 接口，索引在 `data/vectors/<来源>/<集合>/<模型>/index.json`，与 ST 的 vectra 格式相同。更换来源或模型后索引分开保存，需要重新向量化。开启聊天向量化时，删除聊天会一并清除它的索引。
- 斜杠命令：`/vector-threshold`、`/vector-query`、`/vector-max-entries`、`/vector-chats-state`、`/vector-worldinfo-state`。myTavern 没有数据库（Data Bank）和文件附件，相应的文件向量化与 `/db-*` 命令不提供。
- **摘要来源**：「主 API」使用当前聊天连接；「自定义连接」像上下文压缩的自定义 API 一样单独填写来源、接口地址、密钥、模型、提示词后处理和最大回复 tokens（可获取模型列表、测试连接），密钥存在扩展设置里随请求发给服务端，请求在使用统计中记为「向量存储摘要」。不支持 ST 的 Extras 和 WebLLM。

## 上下文管理

内置扩展「上下文管理」分为三个独立界面：上下文占用、使用统计、上下文压缩，各自带自己的设置，从扩展抽屉、魔棒菜单或 `/ctx-open occupancy|usage|compress` 打开；输入框上方的状态栏点开是上下文占用。

- **上下文占用**：参照 Claude Code 的 context usage：当前模型、下一次请求占上下文窗口的 token 与比例、一条占用条，以及按系统与预设、角色设定、世界书、示例、注入、压缩摘要、聊天记录、工具、预留回复到剩余空间的表格。设置里可关闭状态栏、修改缓存有效期。
- **状态栏**：输入框上方显示上下文占用、被预算截断的消息数、已由摘要代替的消息数、是否有摘要待替换和**预计缓存命中**——按当前 API 的缓存规则比较请求前缀，应用各模型的最低长度、断点限制与时效。接口、密钥选择或额外参数变动后隔离旧记录；未公开时长时不显示确定倒计时，实际命中以服务商 usage 为准。
- **缓存规则与识别**：扩展抽屉的「上下文管理 → 提示词缓存」显示当前规则及可搜索的规则表，包括方式、最低 tokens、默认／长缓存时长、读取是否刷新、官方来源与核实日期。服务端请求、AI 回复配置、命中预测与续期使用同一份 `src/core/context/cache-rules.ts`。优先按 URL 主机名识别，再按 API 来源推断代理；未知中转不会仅凭模型名套用官方规则。时长明确区分公开值、估算和未知，手动时长只用于本连接估算。读取不刷新时效的规则不进行自动续期。
- **缓存模式与上游**：现代 OpenAI、OpenRouter Gemini、已登记的 DashScope 模型和 MiniMax Anthropic 接口可选择隐式／显式模式，连接记录会保存选择；显式断点采用各接口对应的格式。OpenRouter 的 Alibaba 显式规则只在 `extraBody.provider.only` 为单一 Alibaba 且 `allow_fallbacks: false` 时生效，`order` 只是偏好；未固定上游时不自动续期。Opus 4.7 的 Bedrock 阈值、Vertex Gemini 的平台阈值与直连分别登记；原生 AWS / Vertex 和 Azure 旧式部署路径没有接入当前适配器，会显示能力说明并暂停预测及续期。OpenAI 的 24h 是保留上限，倒计时按典型 30 分钟估算。
- **规则维护**：每个官方来源单独保存人工核实日期，超过 30 天提示复核。「检查官方文档变化」建立／比较文档指纹，可选每天自动检查，结果保存在 `data/cache-rule-checks.json`；检查失败保留上次成功指纹，变化提示持续保留。抓取成功不代表规则已核实，也不会自动改写语义规则。维护时先查看变化文档并更新 `cache-rules.ts`、`cache-rule-sources.ts` 的规则及对应日期，运行缓存测试；再用 `npx tsx scripts/check-cache-rules.ts --ack-reviewed=openai,router` 明确确认已复核的来源，清除这些来源的变化提示。首次抓取只建立比较基线，网页结构变化也可能触发提示。
- **使用统计**：服务端把每个经过代理的请求记入 `data/usage/usage-YYYY-MM.jsonl`（来源、连接、请求模型与返回模型、角色、聊天、输入／缓存读取／缓存写入／输出／推理、首字延迟、耗时、结束原因）。概览按近 24 小时／7 天／30 天／90 天／全部显示总花费、请求、Token、缓存命中率、均价及与上一周期的对比，角色／来源／连接排行，按模型的花费或 Token、请求量、Token 构成、提示词缓存和缓存命中率图表；日志逐条列出请求并可展开详情；可按连接、模型、来源、角色筛选，导出 CSV／JSON，设置记录保留天数。
- **成本定价**（在使用统计中，参照 CC Switch）：价格保存在本地定价文件 `data/model-pricing.json`（可手动编辑后“重新加载文件”）。每个连接可设默认倍率（中转站按系数计费）和计费模式：返回模型、请求模型或服务商报告的费用（OpenRouter）。可开启自动同步 models.dev 定价（启动时和每天），“常用模型”会为最近 30 天用过、尚无价格的模型补上价格；“选择模型”从 models.dev 搜索导入。模型匹配忽略大小写、服务商前缀、日期后缀和点与短横线的差别，也支持 `*` 通配与 `/正则/`；手动价格同步时不会被覆盖。
- **上下文压缩**：参照 Claude Code 的压缩，分两步进行，两步都不破坏提示词缓存：
  1. **生成摘要**：下一次请求达到第一个阈值（上下文窗口的百分比、tokens，或摘要之后的回复轮数）时，在回复结束后立即用聊天正在使用的连接和模型生成摘要。摘要请求就是聊天的下一次请求：预设、世界书、工具和参数都相同，只在后面接上摘要提示词，所以能读取刚写入的提示词缓存。
  2. **等待与替换**：摘要先存为“待替换”，请求保持不变，缓存继续命中；等摘要之后又新增了第二个阈值的内容，才用它替换它覆盖的全部消息。新增的部分保持原文。下一次请求已放不下完整聊天记录时会提前替换。

  下一轮生成的摘要会把当前摘要一起整合进去。手动操作有“生成摘要”（存为待替换）和“生成并立即替换”（即 `/compact [重点说明]`）；摘要可以编辑、丢弃，也可以撤销替换（回到上一份摘要或完整历史）。被摘要覆盖的消息之后若被编辑、滑动、隐藏或删除，待替换的摘要会作废，按阈值重新生成。聊天文件本身不删改：摘要保存在聊天元数据里，按消息 ID 记录覆盖到哪一条。界面上有当前进度、聊天记录中已替换／待替换／原文的 token 对比，以及每次摘要请求的缓存命中率和用时。

  设置分三页：
  - **基础**：开关与自动压缩、两个阈值；摘要放置位置（聊天记录开头、主提示词前后，或只通过 `{{context_summary}}` 宏引用）及模板；**工具结果清理**——像 Anthropic 的上下文编辑那样，只保留最近几次工具调用的结果，更早的大段结果换成占位文本，按批清理，请求开头不会随每次工具调用变化。
  - **API 配置**：“跟随聊天”使用聊天的连接、模型和生成参数，能命中缓存；“自定义”像 MVU 的额外模型解析一样，在扩展设置里单独填写来源、接口地址、API 密钥、模型、提示词后处理、额外请求头／请求体，以及温度、Top P、Top K、频率／存在惩罚、推理强度等生成参数，随每次请求发给服务端（不会命中聊天请求的缓存）。两种方式都可设最大输出、流式、超时和重试。
  - **提示词**：像预设一样由多条消息组成（名称、身份、内容、开关，可拖动排序），其中“对话上下文”标记代表聊天本次会发送的全部内容；最后一条 AI 消息作为回复开头（预填充）。内置剧情记忆、结构化摘要、精简要点三套，可另存自定义预设。
- 斜杠命令：`/compact [重点说明]`（`/ctx-compact`，加 `apply=false` 只生成不替换）、`/ctx-apply`、`/ctx-undo`、`/ctx-summary`、`/ctx-stats`、`/ctx-open [界面]`。

## 兼容与验证

Token 计数按模型选择 SillyTavern 对应的 tokenizer：OpenAI 使用相同的 BPE 编码，Claude／Llama 等使用 ST 的 WebTokenizers／SentencePiece 库及本机模型文件。未知模型回退到 GPT-3.5 tokenizer；Qwen2／DeepSeek 等额外模型优先读取 ST 缓存，缺失时下载到 myTavern 的 `data/_cache`，下载失败时与 ST 一样回退到 Llama 3。界面计数、世界书预算、历史裁剪及脚本 token API 使用同一套计数，`getTextTokens` 返回真实 token ID。服务商返回的实际 usage 仍单独保留。

移植层覆盖常用 ST 上下文／事件、STscript、酒馆助手 iframe、提示词模板、快速回复、宏、正则、作者注释和用户角色。第三方扩展可以加载，但只能用到 myTavern 实现了的 ST 接口，深度依赖 ST 内部状态或界面的扩展可能部分失效，部分兼容 API 仍为占位实现。

- quiet 和自定义生成使用独立上下文。依赖全局状态的 prompt 钩子禁止重叠准备／递归生成，并明确报错，不等待递归锁。
- 提示词预览不运行任意扩展 JavaScript，模板和自定义宏可能显示未求值原文。检查器可查看实际发送的 prompt。
- 群聊、Text Completion、TTS 不在范围内；不保证所有真实卡、模板、第三方扩展或远程模型均已验收。
- 新聊天仍为 ST JSONL，工具记录使用 `extra.tool_invocations`，附件和归属放在 `extra.mytavern`。原 ST 可读取文件，但不实现 myTavern 的新世界书附件及位置语义。

## 数据与安全

- 首次启动时把 ST 的设置复制一份（扩展设置、用户设置、用户角色、世界书设置、全局正则、背景、作者注释默认值），之后两边各自独立，myTavern **不会写 ST 的 settings.json**；需要时可在「用户设置 → 重新从 SillyTavern 导入设置」。
- 角色卡、世界书、预设、聊天是同一份文件，两边都能看到改动；聊天每次覆盖前备份到 `data/backups/`。**不要在 ST 和 myTavern 里同时打开同一个聊天编辑。**
- 打开内嵌了酒馆助手脚本或局部正则的角色卡时会询问是否允许运行（脚本拥有与页面相同的权限，可以访问网络）；之后可在扩展抽屉里修改。
- AI 回复配置里的修改会自动保存到预设文件。

## 开发

```
src/core/       与运行环境无关的引擎：ST 格式、宏、正则、世界书扫描、prompt 组装与历史裁剪、agent 循环、会话
src/server/     Hono 服务：ST 数据目录读写、设置、LLM 代理（OpenAI 兼容 / Anthropic / 模拟），并在 ST 的路径上提供 ST 的静态资源和扩展导入的 ST 模块；myTavern 扩展的文件与 Git 安装／更新／删除
src/web/st/     ST 兼容层：页面状态、事件、消息渲染、斜杠命令、SillyTavern.getContext、快速回复、主题
src/web/st/th/  酒馆助手移植；src/web/st/ejs/ 提示词模板移植
src/web/ui/     React 面板（以 portal 渲染进 index.html 里 ST 结构的抽屉）和页面外壳
tests/          单元测试，以及对本机 ST 数据的只读集成测试
```

```bash
npm test            # 单元测试 + 本机 ST 数据集成测试（找不到 ST 目录时跳过）
npm run typecheck
npm run build
npm run test:browser # 独立测试目录 + Mock；需本机 Chrome/Edge，或设置 BROWSER_EXECUTABLE
npm run test:browser:regex # 正则界面、持久化、ST 样式和手机布局
npm run test:browser:qr # 快速回复编辑、绑定、自动执行、脚本、导入导出、失败恢复和手机布局
npm run test:browser:api # 隔离本地接口：连接配置、密钥、代理、取消、状态与手机布局
npm run test:browser:vectors # 向量存储：全部向量化、聊天检索插入、世界书向量激活、统计标记
npx tsx scripts/check-cache-rules.ts # 检查官方文档变化，失败来源明确报告；不自动更新规则
node --import tsx tests/browser/cache.mjs # 缓存识别、模式、规则表、来源检查与手机布局
npx tsx scripts/dump-prompt.ts "角色.png" "预设名"   # 打印某张卡的完整 prompt
```

## 许可

`src/web/st/th/` 移植自 JS-Slash-Runner（Aladdin Free Public License），`src/web/st/ejs/` 移植自 ST-Prompt-Template（AGPL-3.0），ST 兼容层参照 SillyTavern（AGPL-3.0）实现。分发 myTavern 时需遵守这些许可证。
