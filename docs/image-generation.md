# 图像生成

内置扩展「Image Generation」就是 ST 的 stable-diffusion 扩展：页面运行 ST 自己的代码（导入的 ST 模块由 myTavern 提供），服务端运行 ST 的 `/api/sd` 等路由，设置、命令、宏和界面都与 ST 相同。设置在扩展抽屉的「Image Generation」里，存放在 `extension_settings.sd`。

- **来源**：Stable Diffusion Web UI（AUTOMATIC1111／Forge）、SD.Next、ComfyUI（本地或 RunPod Serverless）、stable-diffusion.cpp、DrawThings、OpenAI、Google AI Studio／Vertex AI、OpenRouter、xAI、TogetherAI、Pollinations、Stability AI、HuggingFace、Electron Hub、Chutes、NanoGPT、BFL、FAL.AI、AI/ML API、Z.AI、Cloudflare Workers AI。不提供 NovelAI 和 Stable Horde。与 ST 一样，新安装默认选中「Extras API」；myTavern 不连接 Extras，选着它不会出图，使用前在面板里换成其他来源。
- **生成方式**：魔杖菜单的「生成图片」（你自己、角色的脸、你、场景、上一条消息、背景），消息上的生成按钮，`/imagine`（别名 `/sd`、`/img`、`/image`），开启「交互模式」后由聊天中的请求触发（生成拦截器 `SD_ProcessTriggers`），以及开启「函数工具」后模型可以调用的 `GenerateImage` 工具。生成的图片存到 `data/library/user/images/<角色名>/`，作为消息附件显示；视频来源（OpenAI Sora、Google Veo、Z.AI）生成视频。
- **提示词**：按 ST 的生成模式用当前聊天连接写图片提示词（安静生成），可在生成前编辑；角色的正向／负向前缀保存在设置里或角色卡的 `extensions.sd_character_prompt`，`{{charPrefix}}`、`{{charNegativePrefix}}` 宏取得它们。
- **ComfyUI 工作流**：存放在 `data/library/user/workflows/`，首次启动时放入 ST 的两个默认工作流，可在面板里新建、编辑、改名和删除。
- **API 密钥**：需要密钥的来源在面板里有密钥按钮，打开 ST 的密钥管理窗口（可保存多个并选择其一）。密钥只存在服务端，按 ST 的密钥名（如 `api_key_stability`）保存在 `data/script-secrets.json`。OpenAI、OpenRouter、Google AI Studio、xAI、Z.AI 等与聊天连接相同的服务商，未单独保存时使用 API 连接里同一服务商的密钥。

「使用多模态模型生成角色肖像」依赖 ST 的图片描述（caption）扩展，myTavern 不提供。

## 密钥接口

扩展可以使用 ST 的密钥接口：`scripts/secrets.js` 的 `SECRET_KEYS`、`secret_state`、`writeSecret`、`deleteSecret`、`rotateSecret`、`renameSecret`、`findSecret`、`readSecretState`，带 `.manage-api-keys` 类和 `data-key` 的按钮打开密钥管理窗口；服务端的 `/api/secrets/write`、`read`、`find`、`view`、`delete`、`rotate`、`rename`、`settings` 与 ST 相同。`secret_state` 中只有密钥的掩码；`findSecret` 和 `/api/secrets/view` 只在 `config.json` 设置 `"allowKeysExposure": true` 时返回明文。STscript 的 `/secret-*` 命令使用同一份密钥。

## 实现位置

- 页面端（ST 的扩展代码与模板）：`public/scripts/extensions/stable-diffusion/`，由 `src/web/st/globals.ts` 加载
- 服务端路由（ST 的 `stable-diffusion.js` 及 `openai.js`、`google.js`、`openrouter.js` 中的图像部分）：`src/server/image-generation.ts`，在 `src/server/index.ts` 里挂到 `/api/sd/*` 等路径
- 密钥：服务端 `src/server/st-secrets.ts`，页面端 `src/web/st/secrets.ts`
- 默认 ComfyUI 工作流：`src/server/st/workflows/`
