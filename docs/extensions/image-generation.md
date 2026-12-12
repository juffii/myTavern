# 图像生成

图像生成扩展根据聊天内容或你给的描述生成图片，部分来源也能生成视频。它运行的是 SillyTavern 图像生成扩展的代码，设置项、命令和用法与 SillyTavern 中相同，生成请求由 myTavern 的服务器转发。本页说明支持的来源、密钥设置、触发生成的方式、图片的保存与显示，以及提示词模板和风格。

## 打开设置

设置在「扩展程序」抽屉的「图像生成」面板里。「来源」选择用哪个服务生成，选中后下方显示这个来源的地址、密钥、模型和参数。

## 支持的来源

「来源」下拉框中可用的来源如下：

| 来源 | 说明 |
|---|---|
| AI/ML API | 云服务，需要密钥 |
| BFL (Black Forest Labs) | 云服务，需要密钥 |
| Chutes | 云服务，需要密钥 |
| Cloudflare Workers AI | 云服务，需要密钥和账户 ID（见下文） |
| ComfyUI | 本地或远程 ComfyUI，也支持 RunPod Serverless |
| DrawThings HTTP API | 本地 DrawThings |
| Electron Hub | 云服务，需要密钥 |
| FAL.AI | 云服务，需要密钥 |
| Google AI | 需要密钥，可生成图片和视频 |
| HuggingFace Inference API (serverless) | 云服务，需要密钥 |
| NanoGPT | 云服务，需要密钥 |
| OpenAI | 需要密钥，可生成图片和视频 |
| OpenRouter | 需要密钥 |
| Pollinations | 云服务，需要密钥 |
| SD.Next (vladmandic) | 本地或远程 SD.Next |
| Stability AI | 云服务，需要密钥 |
| Stable Diffusion Web UI (AUTOMATIC1111) | 本地或远程 WebUI |
| stable-diffusion.cpp server | 本地 stable-diffusion.cpp 服务 |
| TogetherAI | 云服务，需要密钥 |
| xAI (Grok) | 需要密钥 |
| Z.AI | 需要密钥，可生成图片和视频 |

下拉框中的「Extras API (deprecated)」依赖 SillyTavern Extras，myTavern 不提供 Extras，这个来源无法使用。选择 Cloudflare Workers AI 时，下方会出现「账号 ID」输入框，填入 Cloudflare 账户的 ID，再用「API Key」按钮保存密钥，模型列表才会载入。

生成请求由 myTavern 的服务器发出，所以填写本地服务（WebUI、SD.Next、ComfyUI、stable-diffusion.cpp、DrawThings）的地址时，要填从运行 myTavern 的电脑能访问到的地址。

## API 密钥

需要密钥的来源旁有「API 密钥」和「点击设置」按钮，点击后打开密钥管理窗口，可以保存多个密钥并选择使用哪一个。密钥保存在服务器上。与对话补全来源同名的服务（例如 OpenAI、OpenRouter、Google AI Studio）没有单独保存密钥时，使用「API 连接」中对应连接配置保存的密钥，同一个密钥只需填一次。

## 触发生成

有以下几种方式：

- 魔杖菜单中的「生成图片」：弹出「给我发一张……的照片：」菜单，可选「角色」「角色的脸」「用户」「整个故事」「最后一条消息」「最后一条原始消息」「背景」。除「最后一条原始消息」外，这些模式先用当前连接的 API 根据聊天内容写出图像提示词，再发给图像来源。
- 斜杠命令 `/imagine`（别名 `/sd`、`/img`、`/image`）：参数可以是上面模式的触发词（`you`、`face`、`me`、`scene`、`last`、`raw_last`、`background`），也可以是任意描述，后者按自由模式直接作为提示词。命令返回生成图片的地址。
- 「交互模式」：发送类似 “send me a picture of cat” 的消息时自动生成图片。
- 「使用函数工具」：为 AI 注册一个名为 `GenerateImage` 的工具，由 AI 在对话中判断何时生成图片。需要当前连接开启了工具调用。

相关的开关还有：「生成前编辑提示词」在发送前让你修改提示词；「延长自由模式提示词」用当前连接的 API 扩写自由模式的描述；「自动调整分辨率」把固定宽高比的请求对齐到最接近的已知分辨率。

其他命令：`/imagine-source`（别名 `/sd-source`、`/img-source`）切换来源，`/imagine-style`（别名 `/sd-style`、`/img-style`）切换风格，`/imagine-comfy-workflow`（别名 `/icw`）切换 ComfyUI 工作流。

## 图片的保存与显示

生成的图片作为一条新消息出现在聊天中，发送者是当前角色（群聊中是系统名），消息文字由「图像提示词模板」中的消息模板决定，默认就是提示词本身。图片文件保存在 `data/default-user/user/images/<角色名>/` 中。

「聊天消息可见性（按来源）」按触发方式（「扩展菜单」「快捷命令」「交互模式」「函数工具」）分别决定这些图片消息是否进入之后的提示词；取消勾选的来源生成的消息会被隐藏，不发送给 AI。

## 提示词、风格与模板

「常见提示词前缀」和「常见负面提示词前缀」加在每次生成的提示词前。「角色特定的提示词前缀」和「角色特定的负面提示词前缀」只用于当前角色，群聊中不使用；勾选「绑定到角色卡」后，它们会保存进角色卡数据，随角色卡导出。

「风格」把一组前缀和负面前缀保存为命名的风格，可以随时切换，也可以用 `/imagine-style` 切换。

「图像提示词模板」列出每种模式让 AI 写图像提示词时使用的指令，例如「角色」「整个故事」「最后一条消息」等模式各有一段，以及函数工具的描述和图片消息的模板，都可以修改。

ComfyUI 的工作流保存在 `data/default-user/user/workflows` 中，新安装时带有 SillyTavern 的两个默认工作流，可以在面板中选择、编辑和新建。
