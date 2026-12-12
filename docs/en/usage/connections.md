# API connections

myTavern talks to models through chat completion APIs. This page covers where a connection is set up, which sources are supported, where API keys are stored, and how connection profiles, reverse proxies, model selection and connection tests work.

## The connection panel

Click the plug icon in the top bar to open the **API Connections** panel; when no chat is open, the welcome screen has a button of the same name. From top to bottom the panel holds **Connection Profile**, **Chat Completion Source**, the form of the selected source (key, model and so on), **Prompt Post-Processing**, the action buttons and the connection status. Changes made in the panel are saved automatically.

Every request is forwarded to the model service by the myTavern server. The browser never calls the model API directly and never receives a saved key.

## Supported sources

The **Chat Completion Source** dropdown lists every source. Claude and Google AI Studio use their own native APIs; all other sources use OpenAI's chat completion format.

| Source | API | Default address | Reverse proxy |
|---|---|---|---|
| OpenAI | OpenAI chat completions | `https://api.openai.com/v1` | Supported |
| Custom (OpenAI-compatible) | OpenAI chat completions | You enter it | The address itself is free-form |
| Claude | Anthropic Messages | `https://api.anthropic.com` | Supported |
| DeepSeek | OpenAI chat completions | `https://api.deepseek.com/v1` | Supported |
| Google AI Studio | Gemini native API | `https://generativelanguage.googleapis.com` | Supported |
| Moonshot AI | OpenAI chat completions | `https://api.moonshot.cn/v1` | Supported |
| OpenCode Go | OpenAI chat completions | `https://opencode.ai/inference/go/openai/v1` | Not supported |
| OpenRouter | OpenAI chat completions | `https://openrouter.ai/api/v1` | Not supported |
| SiliconFlow | OpenAI chat completions | `https://api.siliconflow.cn/v1` | Not supported |
| xAI (Grok) | OpenAI chat completions | `https://api.x.ai/v1` | Supported |
| Z.AI (GLM) | OpenAI chat completions | `https://open.bigmodel.cn/api/paas/v4` | Supported |
| Mock (offline test) | No network | None | None |

The SiliconFlow and Z.AI forms have an extra endpoint dropdown. SiliconFlow offers **China (siliconflow.cn)** and **Global (siliconflow.com)**; Z.AI offers **Common API** and **Coding API**, each on the `open.bigmodel.cn` and `api.z.ai` platforms.

When you switch sources, each source keeps its own address, model and key, and they come back when you switch back.

## API keys

Enter the key in the key field of the source's form; it is saved when you click **Connect** or **Test Message**. The field is then cleared and its placeholder reads **Key saved**. The key of **Custom (OpenAI-compatible)** is optional; any other source cannot connect without a key unless a reverse proxy is set for it.

The key button to the right of the field opens the **Manage API keys** window. Each source can hold several keys, each with a label, one of which is in use. In the window you can add one with **Add Secret**, and **Select**, **Copy**, **Rename** or **Delete** each key. By default the list shows only the last three characters of a key.

Keys are stored as plain text in your user folder on the server and are not sent to the browser with the settings:

| File | Contents |
|---|---|
| `data/default-user/secrets.json` | Keys and proxy passwords saved in the **API Connections** panel |
| `data/default-user/script-secrets.json` | Keys that extensions and scripts save under SillyTavern's secret names, in the format of SillyTavern's `secrets.json` |

When an extension reads a key by a name such as `api_key_openai` and has not saved one itself, it gets the key the connection holds for that source, so a key only needs to be entered once, in **API Connections**.

**Copy** needs `allowKeysExposure` turned on in `config.json`; it is off by default. See [Configuration](/en/admin/configuration).

## Custom endpoints and reverse proxies

With **Custom (OpenAI-compatible)** selected, enter the API address in **Custom Endpoint (Base URL)**, for example `http://localhost:1234/v1`. Requests go to `/chat/completions` under that address and the model list comes from `/models`; you do not write these suffixes yourself. If the connection fails, try adding `/v1` to the end of the address. Type the model name into **Enter a Model ID**; after a successful connection you can also pick it from the **Available Models** dropdown.

The **Additional Parameters** button of the custom source opens a window with three fields:

| Field | Format | Effect |
|---|---|---|
| Additional Body Parameters | An object | Parameters added to the request body |
| Excluded Body Parameters | A list of parameter names | Parameters removed from the request body |
| Additional HTTP Headers | An object with string values | Extra request headers |

All three accept JSON or YAML.

Sources marked "Supported" in the table above have a **Reverse Proxy** drawer in their form. Enter the alternative address in **Proxy Server URL**; leave it empty to use the official address. A **Proxy Password**, when set, is sent to the proxy instead of the API key. Fill in **Proxy Name** and click the save button to store the address and password as a proxy preset, which you can then select from the dropdown or delete. A Claude proxy address works with or without a trailing `/v1`.

::: warning
Make sure a reverse proxy is trustworthy before entering a key: the key or proxy password is sent to the proxy address as it is.
:::

## Model list and selection

When you click **Connect**, myTavern asks the API for its model list and fills the model dropdown. Sources differ slightly: OpenAI shows a built-in model list, and with **Show "External" models (provided by API)** checked, the other models the API returns appear in the **External** group; every other source shows the models the API returns, and falls back to a text field for the model name when the API returns no list.

OpenRouter's model list is public, so it is shown before you connect, with names, prices and context sizes. The **Model Sorting** drawer sorts it alphabetically, by prompt price, by completion price or by context size, and can **Group by vendors**. **Use OpenRouter website setting** sends no model, so the default model of your OpenRouter account is used. The OpenRouter form also has the routing settings **Allow fallback models**, **Model Providers**, **Allow fallback providers** and **Model Quantizations**.

## Signing in to OpenRouter

Instead of pasting a key, you can click **Authorize** for OpenRouter. The page goes to openrouter.ai and, once you agree, comes back to myTavern; the new key is saved with the label "OpenRouter OAuth" to the connection that started the authorization. If a key already exists you are asked first whether to create another one, and the existing key is not deleted. **View Remaining Credits** under the key field shows the credits left on the current key.

## Connecting and testing

There are two action buttons:

- **Connect** asks the API for its model list, which confirms that the address and key work. On success the status reads **Valid**; on failure it reads **No connection...** and the reason is shown in a notification. While the request runs the button becomes **Cancel**.
- **Test Message** sends a very short message with the current model and waits for the reply; on success you see **API connection successful!**. This is a real, billed request.

Some APIs provide no model list. The custom source still counts as connected when the list cannot be read, with the status **Status check bypassed**; the OpenAI source needs **Bypass API status check** checked first.

**Auto-connect to Last Server** at the bottom of the panel is unchecked by default. When checked, **Connect** runs automatically each time the page is opened or the connection profile changes.

## Connection profiles

A **Connection Profile** stores a set of connection settings under a name, which makes it easy to switch between APIs and models. While the dropdown shows `<None>`, the current connection is an unnamed, temporary one. The buttons next to it are, in order:

| Button | Effect |
|---|---|
| View connection profile details | Shows or hides what the current profile records |
| Create a new connection profile | Saves the current connection as a new profile; uncheck the items you do not want recorded |
| Update a connection profile | Writes the current changes into the selected profile |
| Edit a connection profile | Renames it, or changes which items it records |
| Reload a connection profile | Discards unsaved changes and restores what the profile records |
| Delete a connection profile | Deletes the selected profile |

A profile can record the source, address, endpoint, model, current preset, key in use, proxy preset, prompt post-processing, cache mode, additional parameters, and the options specific to OpenAI and OpenRouter. Selecting a profile applies all of them, including switching to the preset it records, and then connects automatically. A profile with unsaved changes has `*` after its name; if you switch to another profile then, those changes are not kept.

The `/profile` command switches profiles from the input box.

## Prompt post-processing

**Prompt Post-Processing** rearranges message roles before sending, for APIs that are strict about message order; the default is **None**. The options come in two groups: those ending in "(with tools)" keep tool calling; the others, including **Single user message (no tools)**, remove tools, so the model cannot call any, and the **Agent** panel shows a notice. For tool calling see the [agent overview](/en/agent/overview).

## Reasoning and streaming

These settings are not in the **API Connections** panel but under the first icon of the top bar, **AI Response Configuration**, and are saved with the preset. See [Presets](/en/usage/presets).

**Request model reasoning** controls whether the model is asked to return its thinking, which is shown in a collapsible block above the message text. **Reasoning Effort** has six levels: Auto, Minimum, Low, Medium, High and Maximum. Auto sends no effort parameter; the other levels are converted per source: a thinking budget or effort level for Claude, a thinking budget or level for Google, and low, medium or high for OpenAI-compatible APIs. Both options are shown only for the sources they apply to.

**Streaming** is checked by default, so a reply appears as it is generated. When unchecked, the reply appears all at once when generation ends.

## The mock connection

A fresh install has a single connection profile named "Mock (offline test)", for the source **Mock (offline test)**. It needs no address or key and uses no network: it streams a fixed reply that repeats what you sent, so you can try the interface and test tool calling without a key. This profile cannot be deleted. When you change its source to a real one, myTavern creates a separate `<None>` connection and leaves the mock profile as it is.

The mock connection can also demonstrate tool calls: when tools are available, it calls the first one once before each reply. To choose the tool and its arguments, send a message in the format below; one message may contain several:

```text
[[mock-tool tool_name {"argument": "value"}]]
```
