# Image generation

The Image Generation extension makes pictures from the chat or from a description you give, and some sources also make videos. It runs the code of SillyTavern's Image Generation extension, so its settings, commands and usage are the same as in SillyTavern; generation requests are forwarded by myTavern's server. This page covers the supported sources, setting keys, the ways to trigger a generation, where images are saved and shown, and prompt templates and styles.

## Opening the settings

The settings are in the **Image Generation** panel of the **Extensions** drawer. **Source** picks the service that generates; once chosen, the source's address, key, model and parameters show below it.

## Supported sources

These sources are available in the **Source** drop-down:

| Source | Notes |
|---|---|
| AI/ML API | Cloud service, needs a key |
| BFL (Black Forest Labs) | Cloud service, needs a key |
| Chutes | Cloud service, needs a key |
| Cloudflare Workers AI | Cloud service, needs a key and an account ID (see below) |
| ComfyUI | Local or remote ComfyUI, RunPod Serverless too |
| DrawThings HTTP API | Local DrawThings |
| Electron Hub | Cloud service, needs a key |
| FAL.AI | Cloud service, needs a key |
| Google AI | Needs a key; pictures and videos |
| HuggingFace Inference API (serverless) | Cloud service, needs a key |
| NanoGPT | Cloud service, needs a key |
| OpenAI | Needs a key; pictures and videos |
| OpenRouter | Needs a key |
| Pollinations | Cloud service, needs a key |
| SD.Next (vladmandic) | Local or remote SD.Next |
| Stability AI | Cloud service, needs a key |
| Stable Diffusion Web UI (AUTOMATIC1111) | Local or remote WebUI |
| stable-diffusion.cpp server | Local stable-diffusion.cpp server |
| TogetherAI | Cloud service, needs a key |
| xAI (Grok) | Needs a key |
| Z.AI | Needs a key; pictures and videos |

**Extras API (deprecated)** in the drop-down depends on SillyTavern Extras, which myTavern does not provide, so that source does not work. With Cloudflare Workers AI selected, an **Account ID** field appears below: enter the ID of the Cloudflare account and save the key with the **API Key** button, and the model list loads.

Generation requests are sent by myTavern's server, so for a local service (WebUI, SD.Next, ComfyUI, stable-diffusion.cpp, DrawThings) enter an address that the computer running myTavern can reach.

## API keys

Sources that need a key have an **API Key** label with a **Click to set** button, which opens the key manager; it can hold several keys and choose which one is used. Keys are kept on the server. A service that shares its name with a chat completion source (such as OpenAI, OpenRouter or Google AI Studio) uses the key saved by the matching connection profile in **API Connections** when it has no key of its own, so one key only has to be entered once.

## Triggering a generation

There are several ways:

- **Generate Image** in the wand menu opens a **Send me a picture of:** menu with **Yourself**, **Your Face**, **Me**, **The Whole Story**, **The Last Message**, **Raw Last Message** and **Background**. Except for **Raw Last Message**, these modes first have the current connection's API write an image prompt from the chat, then send it to the image source.
- The `/imagine` slash command (aliases `/sd`, `/img`, `/image`): its argument is either a mode's trigger word (`you`, `face`, `me`, `scene`, `last`, `raw_last`, `background`) or any description, which is used directly as the prompt in free mode. The command returns the address of the generated image.
- **Use interactive mode**: sending a message such as "send me a picture of cat" generates a picture automatically.
- **Use function tool**: registers a tool named `GenerateImage` for the AI, which then decides during the conversation when to generate a picture. This needs tool calling to be on for the current connection.

Related switches: **Edit prompts before generation** lets you change the prompt before it is sent; **Extend free mode prompts** has the current connection's API expand free-mode descriptions; **Snap auto-adjusted resolutions** snaps requests with a fixed aspect ratio to the nearest known resolution.

Other commands: `/imagine-source` (aliases `/sd-source`, `/img-source`) switches the source, `/imagine-style` (aliases `/sd-style`, `/img-style`) switches the style, and `/imagine-comfy-workflow` (alias `/icw`) switches the ComfyUI workflow.

## Where images are saved and shown

A generated image appears in the chat as a new message, sent by the current character (in a group chat, by the system name); its text comes from the message template in **Image Prompt Templates**, which by default is the prompt itself. The image file is saved in `data/default-user/user/images/<character name>/`.

**Chat Message Visibility (by source)** decides, per trigger (**Extensions Menu**, **Slash Command**, **Interactive Mode**, **Function Tool**), whether these image messages go into later prompts; messages generated by an unticked trigger are hidden and not sent to the AI.

## Prompts, styles and templates

**Common prompt prefix** and **Negative common prompt prefix** are added in front of every generation's prompt. **Character-specific prompt prefix** and **Character-specific negative prompt prefix** apply only to the current character and are not used in group chats; with **Shareable** ticked they are saved into the character card's data and exported with it.

**Style** saves a set of prefixes and negative prefixes as a named style that can be switched at any time, also with `/imagine-style`.

**Image Prompt Templates** lists the instruction each mode gives the AI to write an image prompt (modes such as **Yourself**, **The Whole Story** and **The Last Message** each have one), as well as the function tool's description and the image message's template; all of them can be edited.

ComfyUI workflows are kept in `data/default-user/user/workflows`; a new install comes with SillyTavern's two default workflows, and workflows can be chosen, edited and created in the panel.
