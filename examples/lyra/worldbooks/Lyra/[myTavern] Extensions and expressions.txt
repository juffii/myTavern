---
strategy:
  type: selective
---
Purpose: myTavern's extensions: which are built in, installing, updating and removing third-party ones and how they load; using character expressions (portraits) and vector storage.

[Built-in extensions]
Always present, can be turned off, and take the place of installed extensions of the same name: Tavern Helper (JS-Slash-Runner), Prompt Template (ST-Prompt-Template, i.e. EJS), Quick Replies, regexes, Connection Manager, vector storage, character expressions, and myTavern's own context manager. Managed in Extensions → Manage extensions.

[Third-party extensions]
- Installed from a Git address (a branch or tag can be given) into myTavern's data/extensions/; needs Git on the computer. The repository's root must have a manifest.json.
- Check for updates / update: fast-forwards to the remote branch; takes effect after reloading the page. Removing one also clears its disabled record.
- Loading rules are ST's: the disabled list, minimum versions, dependencies (which can be built-in extensions); extensions needing the Extras API are not supported; generate_interceptor and hooks are.
- Extensions can use only the ST interfaces myTavern implements; ones deeply tied to ST's internal state or interface may partly fail.
- ?safemode in the address skips all third-party extensions (for troubleshooting).

[Character expressions]
Where: Extensions → Character Expressions.
- Open a character's chat, then upload images, or import images or a ZIP in bulk (named like joy.png, joy-1.webp; 28 standard labels plus custom ones).
- Manual mode by default (click to switch); with "Main API", each reply is followed by a separate request to classify the expression (extra cost).
- Image sets are found by the character's display name by default; ST's characters/<name>/ is read directly; characters with the same name can override with a folder.
- Commands: /expression-set joy, /expression-set #reset, /expression-list, /costume <set>.
- In cards: when the AI outputs an agreed mood tag, a script can call /expression-set to switch the portrait.

[Vector storage]
Where: the vector storage settings in the extensions drawer.
- Chat vectorization: old messages are embedded, and before generating, the old messages most similar to the last few are retrieved and inserted into the prompt (the chat file is not changed). "Long-term memory" for very long chats.
- Worldbook vectorization: entries with strategy.type vectorized; those most similar to the recent messages are forced active for this generation.
- Sources: OpenAI-compatible APIs, various providers, Ollama and others, or local Transformers (reusing models ST downloaded).
- Commands: /vector-query, /vector-threshold and more.
For cards: activating worldbook entries by keys is more controllable; vectorization suits a mass of settings keys can hardly cover, but its effect depends on the embedding model — playtest to confirm.
