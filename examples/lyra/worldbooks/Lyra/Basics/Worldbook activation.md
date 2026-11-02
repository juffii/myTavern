---
strategy:
  type: selective
---
Purpose: constant and selective entries, keys and secondary logic, scan depth, recursion, sticky/cooldown/delay, and techniques such as activator entries and one-time events.

[When one entry is activated]
The entry must be enabled and pass its probability roll (100% by default); then its strategy decides:
- constant: nothing more needed; always activated.
- selective: one of its keys must appear in the text being scanned. A selective entry needs at least one key, or scanning never activates it.
- vectorized: activated by vector similarity; rarely used.
Where an activated entry appears is in Basics/Prompt order and insertion positions.md: constant entries at their position, selective entries always at depth 0 of the chat history (after this turn's user input).

[Keys]
- Any one of strategy.keys appearing is enough. A key is exact text, or a regular expression /expression/flags, such as /好感度: [0-9]{1,2}\b/.
- strategy.keys_secondary works with its logic: and_any (at least one secondary key must also appear), and_all (all of them), not_any (none of them), not_all (at least one missing).
- not_any and not_all are reliable only when scanning the chat text: ST only activates entries and never deactivates them, so text that appears later during recursion does not undo an activation.
- caseSensitive and matchWholeWords follow the global settings unless set.

[The text being scanned]
- A scan depth of n scans only the last n messages (globally often 2: the last user input and the last AI reply); strategy.scan_depth sets it for one entry.
- Before scanning, macros are replaced and prompt regexes (destination prompt) applied, so content hidden by a regex does not trigger keys, and macro values do take part in matching.
- Prompts injected by scripts with injectPrompts and should_scan: true are scanned too (position: 'none' makes them scanned but not sent to the AI).

[Recursion]
After the first pass, the content of every activated entry (also through macros and regexes) is added to the text being scanned and scanned again, until a pass activates nothing new.
- recursion.prevent_incoming: only the chat text can activate this entry.
- recursion.prevent_outgoing: this entry's content takes no part in later passes.
- recursion.delay_until: n: activated only from recursion pass n on. Use with care: recursion stops when nothing new is activated, so too large a value may never be reached.
- An entry that failed its probability roll once is not considered again in this scan.
A constant entry whose text contains a selective entry's key activates that entry every turn — making it constant in effect. Constant entries that mention many names (a world overview, a cast list) usually want recursion.prevent_outgoing; check which entries recursion pulls in with preview_prompt (or the recursion example in Tools/Shell and workspace.md).

[Timed effects]
Only for the current chat; rerolling or deleting messages rolls back the effects those messages triggered, and changing an entry clears its triggered effects.
- effect.sticky: n: after activation, stays activated for the next n messages, whatever the keys and probability.
- effect.cooldown: n: after activation, cannot be activated for the next n messages. Works with sticky: first stays activated, then cools down.
- effect.delay: n: can be activated only once the chat has at least n messages.

[Common techniques]
- A one-time event: cooldown 9999, with a moderate sticky to let the event last a few turns.
- A selective entry that is always activated: the key /./s.
- Activated only when the text lacks certain words: key /./s, secondary logic not_any, the words that must not appear as secondary keys.
- An activator entry: when several entries share one set of keys, create a "<character>-activator" entry whose keys are the real trigger words and whose content is a dedicated marker such as 【【络络】】; the other entries' only key is 【【络络】】. Later, only the activator needs changing.
- Staged content (affection in stages and the like) is now done with MVU variables and EJS conditions, far more reliable than matching numbers with regex keys; see EJS/Dynamic prompt examples.md.

[Controlling activation with code]
- EJS: <%_ if (condition) { _%> controls whether a part is sent; await getwi('entry name') takes another entry's content directly; await activewi('entry name') makes ST activate it by its own logic (it affects this generation only when called in an @@generate_before entry).
- By default EJS processes content after worldbook activation, so text EJS outputs cannot trigger selective entries; @@preprocessing on an entry's first line processes that entry before activation.
- Tavern Helper scripts: injectPrompts can inject text only for scanning (with a filter condition), or scripts can listen to events and change worldbooks. See Tavern Helper/API - generation and injection.md.
