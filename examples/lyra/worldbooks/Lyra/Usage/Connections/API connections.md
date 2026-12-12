---
strategy:
  type: selective
---
Purpose: providers, connection profiles, keys and proxies, models, extra parameters, post-processing, errors

myTavern talks to language models through Chat Completion APIs, set up in the API Connections panel on the top bar. A connection is the provider, its address, the API key and the model; connection profiles save such setups under a name so they can be switched quickly.

## Providers

The supported providers are OpenAI, Custom (any OpenAI-compatible API), Claude, DeepSeek, Google AI Studio, Moonshot AI, OpenCode Go, OpenRouter, SiliconFlow, xAI and Z.AI, plus Mock. Text Completion backends are not supported.

A few providers have extra options, as in SillyTavern. Google AI Studio uses Gemini's own API, which supports thinking, tool calls with thought signatures, Google Search and image output. OpenRouter offers its model list grouped by vendor, fallback models, provider order and fallbacks, quantizations, OAuth login, remaining credit, middle-out, Min P, Top A and repetition penalty, and a maximum prompt cost. SiliconFlow and Z.AI let the user choose an endpoint. OpenCode Go is a subscription gateway with a single OpenAI-compatible address; myTavern adds the client name and session headers it requires.

Mock costs nothing and answers with canned replies. It is meant for trying the interface and testing flows without spending credit.

## Connection profiles

The panel works like SillyTavern's Connection Manager. Changes to the form take effect immediately. When they differ from the selected profile, an asterisk appears; Update saves the current values into the profile, and Reload restores the saved ones. "<None>" means the current connection is not tied to any profile. /profile <name> switches profiles from the input box, and /model shows or switches the model.

## API keys and proxies

A key typed into the panel is saved when Connect is pressed. The key button next to the field adds, selects, renames and deletes saved keys, and each provider remembers its own address, model and key. Keys are stored in data/default-user/secrets.json on the server and never reach the browser. On the first start, myTavern copies the keys that SillyTavern's connections use; it does not read ST's key file after that.

Reverse proxies can have passwords and can be saved as named presets; their passwords are kept on the server as well. The allowKeysExposure setting in config.json, off by default, lets STscript's key commands and extensions read saved keys in plain text.

## Models and extra parameters

For a Custom endpoint that does not provide a model list, the panel shows "status check skipped"; typing the model name and sending a test message is enough. Extra parameters add request body fields and headers, written as JSON or YAML, and can exclude body fields.

Sampling parameters, the context size and the reply length belong to the preset, not the connection (Usage/Prompts/Preset parameters.md).

## Prompt post-processing and tools

Prompt post-processing adapts the messages to what an API accepts, for example by merging consecutive messages of the same role, or by the semi-strict, strict and single-user-message modes. Each option comes in two variants, with tools and without. An option without tools sends no tools at all, so neither Lyra's tools nor those of characters and extensions are available; the Agent panel warns about this.

## Errors

| What happens | Likely cause |
|---|---|
| 401 or 403 | a wrong or expired key, or a wrong proxy password |
| 404 | a wrong address or model name, or the wrong path for a Custom endpoint |
| 429 | a rate limit, or the quota is used up |
| 400 about thinking or signatures | earlier thinking sent back in a form the API refuses (Usage/Connections/Reasoning and thinking.md) |
| replies cut off | the preset's maximum response length is too small |
| "exceeds the context" | the preset's context size is smaller than the prompt, or larger than the model allows |
| the AI never calls tools | post-processing without tools, tool calling off in the Agent panel, or a model without tool calls |
