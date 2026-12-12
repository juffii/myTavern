# Compatibility

This page lists, area by area, how myTavern is compatible with the SillyTavern ecosystem: which data formats it reads and writes, which SillyTavern interfaces it gives extensions, which SillyTavern HTTP endpoints its server answers, which SillyTavern version it follows, which chat completion sources it supports, and what it clearly does not implement. It is written mainly for extension authors and for users moving existing SillyTavern content to myTavern.

## The SillyTavern version followed

myTavern's compatibility layer follows SillyTavern 1.19.0. The version comes from the files the sync script `scripts/sync-st.ts` takes from a SillyTavern release (see [Contributing](/en/dev/contributing)); myTavern's `/version` endpoint answers `SillyTavern:1.19.0:myTavern` accordingly, and the `minimum_client_version` of extension manifests is compared with it.

The sync takes: the export names of SillyTavern's script modules, `lib.js` and `constants.js`, the stylesheets, the HTML templates of built-in extensions, the zh-cn and zh-tw locale files, the model lists of the connection panel, and the default chat completion preset of a new user. The UI's Chinese text therefore matches SillyTavern's translation.

## Data formats

myTavern's user folder `data/default-user` is laid out like a SillyTavern user directory, and the formats below are the same as SillyTavern's, so files can be used in either. With a SillyTavern data directory configured, SillyTavern's character cards, worldbooks and presets show in myTavern read-only; see [Using SillyTavern's data](/en/guide/sillytavern-data).

| Content | Format |
|---|---|
| Character cards | PNG (reads the `ccv3` or `chara` text chunk and writes both when saving) and JSON; V1, V2 (`chara_card_v2`) and V3 (`chara_card_v3`) are read; an embedded worldbook (`character_book`) can be imported along with the card. Import also takes YAML, CHARX and BYAF, saving the expressions, backgrounds and images of an archive and the scenarios of a BYAF file where SillyTavern does |
| Worldbooks | SillyTavern's worldbook JSON, in `worlds` |
| Presets | SillyTavern's chat completion preset JSON, including the prompt order and preset-bound regexes, in `OpenAI Settings` |
| Chats | JSONL: a chat header on the first line, then one message per line; character chats in `chats/<character>/`, group chats in `group chats`, group definitions in `groups` |
| Regex | SillyTavern regex script JSON; global, preset-scoped and character-card-scoped (`extensions.regex_scripts`) scripts are all supported |
| Quick replies | SillyTavern quick reply set JSON, in `QuickReplies` |
| Themes | SillyTavern theme JSON, in `themes` |
| Backgrounds and persona avatars | Image files, in `backgrounds` and `User Avatars` |
| Vector indexes | The format of SillyTavern's `vectors` folder, in `data/default-user/vectors` |

## Extension interfaces

Third-party extensions find SillyTavern's page environment in myTavern:

- `SillyTavern.getContext()`: has every key of SillyTavern 1.19.0's context. The chat, chat metadata, character list, `extensionSettings`, extension prompts and so on are live objects that can be changed in place, as in SillyTavern.
- Page globals: the libraries SillyTavern loads as page scripts, such as jQuery 3.5.1, jQuery UI, toastr and select2, plus `_` (lodash), `YAML`, `z` (zod), `showdown`, `DOMPurify`, `hljs` and `SillyTavern`.
- SillyTavern script modules: the modules extensions import by relative path (`script.js`, `scripts/extensions.js`, `scripts/popup.js`, `scripts/world-info.js`, `scripts/slash-commands/SlashCommandParser.js` and so on) are answered by myTavern's server, exporting every name of SillyTavern 1.19.0's module at the same path. Implemented names are bound to myTavern's implementation and change with the state like SillyTavern's `let` bindings; names not implemented yet can still be imported and, when called, print `[myTavern] SillyTavern's <name> (<module>) is not available in myTavern` in the console instead of breaking the whole extension.
- Events: `eventSource` and `event_types` use SillyTavern's event names and fire at the corresponding moments with the same arguments. Handlers of `CHAT_COMPLETION_PROMPT_READY` and `CHAT_COMPLETION_SETTINGS_READY` may rewrite the messages of the prompt, except tool calls and tool results: those reach the model as they are, so macros or templates in a file a tool read are not evaluated.
- Slash commands and STscript: the STscript syntax (pipes, closures, variables, macros and so on) is implemented by myTavern's own parser, with command declarations and help text taken from SillyTavern. Extensions can register commands with `SlashCommandParser.addCommandObject` and `registerSlashCommand`.
- Macros: SillyTavern's macros, and the registration interface of SillyTavern 1.19's macro engine (`macros.register` and so on); macros registered by extensions work wherever macros are substituted.
- Generation: `generate`, `generateQuietPrompt`, `generateRaw`, `sendStreamingRequest`, `ChatCompletionService` and `ConnectionManagerRequestService`; function tool registration through `ToolManager`; `generate_interceptor` in manifests. Generation requests go through `/api/backends/chat-completions/generate` in SillyTavern's format, so extensions that rewrite requests by patching `window.fetch` see them and can replace them.
- Extension manifests: `loading_order`, `js`, `css`, `i18n`, `minimum_client_version`, `requires`, `dependencies`, `hooks` and `generate_interceptor` are handled by SillyTavern's rules; see [Installing and managing extensions](/en/extensions/installing).

## SillyTavern endpoints the server answers

The SillyTavern HTTP endpoints that extensions and character card scripts call directly are answered by myTavern's server with the same request and response formats:

| Area | Endpoints |
|---|---|
| Character cards | `/api/characters/all`, `/get`, `/create`, `/edit`, `/edit-avatar`, `/edit-attribute`, `/merge-attributes`, `/rename`, `/duplicate`, `/export`, `/delete`, `/import`, `/chats` |
| Chats | `/api/chats/get`, `/save`, `/rename`, `/delete`, `/search`, `/group/get`, `/group/save`, `/group/info`, `/group/delete`, `/import`, `/group/import`, `/export`, `/recent` |
| Groups | `/api/groups/all`, `/create`, `/edit`, `/delete` |
| Worldbooks | `/api/worldinfo/get`, `/edit`, `/list`, `/import`, `/delete` |
| Presets | `/api/presets/save`, `/delete`, `/restore` (`apiId` `openai`, `instruct`, `context`, `sysprompt` or `reasoning`) |
| Themes, Quick Replies and layouts | `/api/themes/save`, `/delete`; `/api/quick-replies/save`, `/delete`; `/api/moving-ui/save` |
| Settings | `/api/settings/get`, `/save`, `/make-snapshot`, `/get-snapshots`, `/load-snapshot`, `/restore-snapshot` |
| Generation and tokenizers | `/api/backends/chat-completions/generate`, `/status`, `/process`, `/bias`; `/api/tokenizers/<tokenizer>/encode`, `/decode`, `/api/tokenizers/openai/count` |
| Files and images | `/api/files/upload`, `/verify`, `/delete`, `/sanitize-filename`; `/api/images/upload`, `/list`, `/folders`, `/delete` |
| Avatars and backgrounds | `/api/avatars/get`, `/upload`, `/delete`; `/api/backgrounds/all`, `/folders`, `/upload`, `/rename`, `/delete` |
| Image metadata | `/api/image-metadata`, `/all`, `/cleanup`, `/folders/get`, `/folders/create`, `/folders/update`, `/folders/set-thumbnails`, `/folders/assign`, `/folders/unassign`, `/folders/delete` |
| Assets | `/api/assets/get`, `/download` (only from the sites `whitelistImportDomains` lists in the [configuration](/en/admin/configuration)), `/delete`, `/character` |
| Stats and chat backups | `/api/stats/get`, `/recreate`, `/update`; `/api/backups/chat/get`, `/download`, `/delete` |
| Model and credit lists | `/api/openrouter/models/providers`, `/models/multimodal`, `/models/embedding`, `/credits`; `/api/nanogpt/credits`, `/models/providers`; `/api/openai/electronhub/models`, `/chutes/models/embedding`, `/nanogpt/models/embedding`, `/siliconflow/models/embedding`, `/workers-ai/models/embedding` |
| Extensions | `/api/extensions/discover`, `/install`, `/update`, `/delete`, `/version`, `/branches`, `/switch`, `/move` |
| Secrets | `/api/secrets/read`, `/write`, `/view`, `/find`, `/rotate`, `/rename`, `/delete`, `/settings` |
| Image generation | `/api/sd/…`, `/api/openai/generate-image`, `/generate-video`, `/api/google/generate-image`, `/generate-video`, `/api/openrouter/models/image`, `/image/generate` |
| Vectors | `/api/vector/insert`, `/query`, `/query-multi`, `/list`, `/delete`, `/purge`, `/purge-all` |
| Search | `/api/search/visit`, `/transcript`, `/searxng` |
| Server plugins | `/api/plugins/<id>/…` |
| Other | `/api/content/importURL`, `/importUUID`, `/api/ping`, `/csrf-token`, `/version`, `/thumbnail`, `/proxy/<address>` (once `enableCorsProxy` is on in the [configuration](/en/admin/configuration)) |

Static content is at SillyTavern's addresses too: `/characters/`, `/backgrounds/`, `/User Avatars/`, `/user/images/`, `/user/files/`, `/assets/`, `/script.js`, `/lib.js` and `/scripts/…`, with third-party extensions at `/scripts/extensions/third-party/<folder>/`.

`/lib.js` exports the same names as SillyTavern's. The libraries the page itself uses (lodash, DOMPurify, highlight.js, Handlebars, showdown, moment, Fuse, localforage, Popper, yaml and a few more) are the page's own instances, the same objects as the globals `window._`, `window.DOMPurify` and so on; the rest (chevrotain, morphdom, seedrandom and others) come with `/lib.js`. The first import of `/lib.js` by an extension gives highlight.js its full list of languages.

## Chat completion sources

| Source | API type |
|---|---|
| OpenAI | OpenAI |
| Custom (OpenAI-compatible) | Any OpenAI-compatible endpoint |
| Claude | Anthropic |
| DeepSeek | OpenAI-compatible |
| Google AI Studio | Gemini |
| Moonshot AI | OpenAI-compatible |
| OpenCode Go | OpenAI-compatible |
| OpenRouter | OpenAI-compatible |
| SiliconFlow | OpenAI-compatible |
| xAI (Grok) | OpenAI-compatible |
| Z.AI (GLM) | OpenAI-compatible |
| Mock (offline test) | A test source that makes no network requests |

Connection settings are described in [Connections](/en/usage/connections).

## Built-in extensions and server plugins

Of SillyTavern's extensions, myTavern has Character Expressions, Image Generation, the Data Bank, Quick Replies, Regex, Connection Profiles and Vector Storage built in, plus its own Context Manager; third-party extensions are installed from Git, see [Installing and managing extensions](/en/extensions/installing). SillyTavern server plugins are loaded by SillyTavern's rules, see [Server plugins](/en/extensions/server-plugins).

## Not supported

myTavern does not implement the following:

- Text Completion APIs, such as KoboldAI, Text Generation WebUI and NovelAI text generation. `main_api` is always `openai`, and `TextCompletionService` is an empty object.
- SillyTavern chat completion sources not in the table above have no dedicated connection type; services with an OpenAI-compatible API can be connected through **Custom (OpenAI-compatible)**.
- SillyTavern Extras. Extensions whose manifest declares `requires` (Extras modules) are not loaded, and the Extras source of Image Generation does not work.
- SillyTavern's own extensions other than the built-in ones listed in the previous section, such as TTS (text to speech), Summarize, Chat Translation and Image Captioning. Names such as `getMultimodalCaption` in `scripts/extensions/shared.js` are only stubs.
- The NovelAI Diffusion and Stable Horde sources of Image Generation.
- A local classifier for Character Expressions; expressions are set manually or classified by the current connection's API.
- Extras and WebLLM as Vector Storage summary sources; summaries use the current connection or a custom connection.
- SillyTavern's data cleanup tool (`/api/data-maid/…`) and the callback of OpenRouter's sign-in (`/callback/openrouter`); an OpenRouter key is entered in the connection directly.
- Installing extensions from SSH addresses; only HTTP and HTTPS Git URLs are supported.
