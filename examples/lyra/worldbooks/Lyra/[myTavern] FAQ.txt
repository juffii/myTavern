---
strategy:
  type: selective
---
Purpose: Common problems when using myTavern and what to do: cards that do not open or whose scripts do not run, worldbooks not taking effect, odd variables and UIs, presets and worldbooks mixed up, the AI not calling tools, server and page problems.

[A card's scripts do not run / the status bar never appears]
- "Allow scripts" was declined when opening the card: allow them again in the extensions drawer's Tavern Helper (scripts) and regex settings.
- Tavern Helper or Prompt Template is turned off: Extensions → Manage extensions.
- A script failed to load from a CDN (network): the log viewer has the error; try another network or CDN address.
- An MVU card's variables are initialized only in a new chat.

[A worldbook does not take effect]
- The worldbook is not bound to the card, or the global worldbook is off: check with /getcharbook, /getglobalbooks.
- The preset lacks the worldInfoBefore/worldInfoAfter marker, or it is switched off: constant entries at that position are not sent.
- A selective entry's keys did not match: the scan depth is too small, or the keys are written wrong; in myTavern selective entries are inserted at depth 0.
- An EJS error in an entry: its content is sent as it is; look at the prompt actually sent in the viewer.

[An entry was changed but nothing changed]
Depth entries and selective entries are evaluated only at a turn's first generation, and regenerating reuses the old snapshot: send a new message or start a new chat to see it. Constant entries before or after the character definition are evaluated for every request.

[Something else got mixed into play]
- Chats with Lyra use the Lyra preset; to play another card, switch back to your play preset (/preset <name>).
- A card's worldbook set as a global worldbook enters every chat (chats with Lyra included): make only the books you need global, and switch them off afterwards (/world state=off <name>).

[The AI does not call tools / tool calls fail]
- The Agent panel: tool calling is not "off"; the tool is not switched off on its own; the tool call limit is enough.
- The API connection's post-processing uses an option without tools.
- The model or API does not support tool calls: myTavern falls back to a text protocol, but weak models may not follow it.

[Page and server]
- "The server does not provide an endpoint": the server was not restarted after an update; stop it and run Start.bat or npm start again, then reload the page.
- A slow page: too many messages, each with a large UI — give UI regexes max_depth; turn off unused extensions.
- A third-party extension breaks the page: open with ?safemode in the address, then turn it off in Manage extensions.
- Other devices cannot connect: host must be 0.0.0.0, the firewall must allow the port, and an access password must be set.
- The shell tool says commands are off: set "allowShell": true in config.json and restart myTavern.

[Unexpected costs]
Usage statistics (/ctx-open usage) show which source spent it (chat, playtest, compression, vectors, extensions); tens of thousands of prompt tokens a turn are common for large cards — enable prompt caching, and reduce the standing content.
