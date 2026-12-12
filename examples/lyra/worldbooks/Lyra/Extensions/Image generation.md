---
strategy:
  type: selective
---
Purpose: image sources, ways to generate, image prompts and character prefixes, ComfyUI workflows, keys

Image Generation creates pictures, and with some sources videos, from the chat. It is SillyTavern's Image Generation extension, built into myTavern, so its settings, commands, macros and interface are SillyTavern's. It is set up under Extensions → Image Generation.

## Sources

Images can be generated locally with Stable Diffusion Web UI (AUTOMATIC1111 or Forge), SD.Next, ComfyUI, stable-diffusion.cpp or DrawThings, or through services: ComfyUI on RunPod Serverless, OpenAI, Google AI Studio and Vertex AI, OpenRouter, xAI, TogetherAI, Pollinations, Stability AI, HuggingFace, Electron Hub, Chutes, NanoGPT, BFL, FAL.AI, AI/ML API, Z.AI and Cloudflare Workers AI. NovelAI and Stable Horde are not available. A new installation starts with the Extras API selected, which myTavern does not have, so another source has to be chosen first.

## Generating

There are several ways to generate a picture. Generate Image in the wand menu offers pictures of the user, of a character's face, of the scene, of the last message, or a background. Each message has a generate button. /imagine <prompt>, also /sd, /img or /image, generates from the input box. In interactive mode, asking for a picture in the chat ("draw …") starts a generation. With the function tool on, the model can call the GenerateImage tool itself (Usage/Agent/Tools and the Agent panel.md).

Pictures are saved in data/default-user/user/images/<character>/ and shown as attachments on messages. Video sources, OpenAI Sora, Google Veo and Z.AI, make videos instead.

## Prompts

Unless the prompt is given directly, the chat's connection writes the image prompt in a quiet generation, and it can be edited before the picture is made. Each character can have a positive and a negative prefix, kept in the settings or in the character card (extensions.sd_character_prompt), and the macros {{charPrefix}} and {{charNegativePrefix}} return them.

## ComfyUI workflows

ComfyUI workflows are stored in data/default-user/user/workflows/ and can be created, edited, renamed and deleted in the panel. SillyTavern's two default workflows are added the first time myTavern starts.

## Keys

Sources that need an API key have a key button that opens the key manager, where several keys can be saved and one selected. Keys stay on the server, in data/default-user/script-secrets.json. For a provider that is also set up in API Connections, its connection key is used when no key is saved here.
