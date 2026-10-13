---
strategy:
  type: selective
---
Purpose: myTavern's API connections: using connection profiles, managing keys, reverse proxies, model lists, post-processing and tools, extra parameters, the mock connection, and common connection errors.

[Connection profiles]
- The API panel follows ST's connection profile flow: each profile records the source, address, model, key choice and so on. "<None>" means the current connection is bound to no profile.
- The form takes effect at once; an asterisk means it differs from the recorded profile: "Update" records the current values, "Reload" restores the recorded ones.
- On the first start, connections are imported from ST (including the current API address and model); API keys reuse ST's secrets.json and are read only on the server, never in the browser.
- Slash commands: /profile <name> switches profiles; /model shows or switches the model.

[Keys]
- An API key typed in is stored in myTavern after clicking "Connect"; the key button adds, selects, renames and deletes keys.
- Each provider remembers its own address, model and credentials.
- Reverse proxies support passwords and named presets; proxy passwords are also kept only on the server.

[Models and status]
- When a custom endpoint lacks a model list, it shows "status check skipped"; type the model name by hand and send a test message.
- Extra parameters support JSON / YAML request bodies and headers, and excluding body fields.

[Post-processing and tools]
Prompt post-processing (merging messages, strict mode…) comes "with tools" or "without tools", and that really changes what is sent and which tools are registered: with a post-processing option without tools, the AI cannot use tools (neither Lyra's nor those cards register). The Agent panel points this out.

[The mock connection]
Settings have a "Mock" connection that costs nothing, for trying the interface and flows offline. It gives no real replies.

[Common problems]
| Symptom | Likely cause |
|---|---|
| 401/403 | a wrong or expired key; a wrong proxy password |
| 404 | a wrong address or model name; the wrong path for a custom endpoint |
| 429 | rate limits, or quota used up |
| Tool calls fail, or the AI never calls tools | post-processing without tools; an API without native tool calls (myTavern falls back to a text protocol); tools switched off in the Agent panel |
| Replies cut off | the preset's maximum reply length is too small |
| "Exceeds the context" | the preset's maximum context is smaller than the prompt |
When troubleshooting, ask the author for the exact error text; connection problems need the author to act in the API panel — you cannot change keys yourself.
