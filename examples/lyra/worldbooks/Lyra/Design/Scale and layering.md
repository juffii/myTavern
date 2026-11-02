---
strategy:
  type: selective
---
Purpose: How a large card keeps tokens and attention in check: content in four layers — standing, on demand, dynamic, scripted; a token budget; lean/full versions; which layer something belongs in.

[Why layers]
A card with hundreds of entries and hundreds of thousands of characters of setting, all sent to the AI, means hundreds of thousands of tokens a turn — expensive, slow, and the AI cannot find what matters. Good large cards often actually send a tenth of that or less per turn: most of the setting is not sent normally and appears only when needed.

[Four layers]
1. The standing layer (constant, before or after the character definition): what every turn needs: the world overview, the core rules, the main characters' core settings, the output format. Kept compact. Its content is stable and can be cached.
2. The on-demand layer (selective): what is needed only when mentioned: places, factions, side characters, items, terms, history. There can be hundreds of entries. The keys must be precise; see Worldbooks/Organizing large worldbooks.md.
3. The dynamic layer (MVU variables + EJS): what changes with the state: the current stage's rules, a persona by relationship stage, triggered events, details of the current place. Only the one copy that fits the current state is sent at a time. What may change every turn goes at depth 0; what changes only at a stage change (a persona by relationship stage) can also go after the character definition.
4. The logic layer (scripts): calculation and control that never enter the prompt: numeric settlement, stage changes, switching entries by variable, injecting keys only for scanning.

[A token budget]
When planning, estimate what one turn's prompt is made of, for example:
| Part | Budget |
|---|---|
| The preset | the player's choice, not yours to control |
| Standing settings | several thousand to ten-odd thousand tokens |
| On-demand entries | the few entries activated per turn |
| Dynamic entries + the variable list + the output format | a few thousand |
| The chat history | what is left |
The numbers are a sense of proportion, not targets: settle the budget with the author by the card and the model. When done, check the real numbers with preview_prompt; when a part is clearly over, split it or make it on demand.

[Lean / full versions]
Important characters and long settings can have two versions, such as a character entry "XX [Lite]" (short, enabled by default) and "XX [Pro]" (several times longer, disabled by default), for players to choose by their model and budget. A $设置 variable + EJS can also choose within one entry.

[Which layer: how to judge]
- In what share of turns is this content useful? Most turns → standing; only when a particular topic, place or character comes up → on demand; only in a particular state → dynamic.
- Does it change every turn? What changes does not go before or after the character definition (it breaks the cache); it goes at depth 0 (at depth 1 or more, the chat history after it is processed again every turn).
- Must it be exact? Exact numbers and calculations go in variables and scripts, not into rules the AI remembers by itself.

[Interfaces between layers]
- The dynamic layer reads state through variables, and takes on-demand entries' content with getwi (see EJS/Dynamic prompt examples.md, on long content in separate entries).
- The logic layer activates the on-demand layer's selective entries by injecting text only for scanning (see Tavern Helper/API - generation and injection.md), or switches entries directly (see Tavern Helper/Controlling worldbooks dynamically.md).
- The standing layer uses recall to make the AI remember full rules placed somewhere unobtrusive; depth 0 holds only short reminders.
