---
strategy:
  type: selective
---
Purpose: How myTavern differs from SillyTavern for card writing: built-in extensions, selective entries at depth 0, per-turn snapshots and lifecycle, cards registering AI tools, what to watch for when testing.

The cards you make are played in myTavern. myTavern is compatible with SillyTavern's cards, worldbooks, presets and common extensions, but organizes prompts by rules of its own: when writing cards, myTavern's behavior is what counts.

[Built-in extensions]
- Tavern Helper, Prompt Template (EJS), regexes and Quick Replies are ported versions built into myTavern, on by default; players need not install them (they can be turned off in Extensions → Manage extensions). The APIs match the originals.
- MVU is not an extension: the card's script loads it from the network.
- The first time a player opens a card with scripts, myTavern asks whether to allow them.
- For debugging: Tavern Helper settings' prompt viewer (what is actually sent), the variable manager (MVU variables under message), the log viewer (scripts' console output).

[How prompts are organized]
A whole chat is one continuing conversation; tool calls and results in AI replies stay in the chat history too. The rules that matter for card writing (details in Basics/Prompt order and insertion positions.md):
- An activated selective entry is inserted at depth 0 of the chat history (after this turn's user input); its role and lifecycle can be set, while position.type and depth have no effect on it.
- Depth entries and selective entries are evaluated once at the turn's first generation and reused within the turn; lifecycle is single_turn (default) or persistent.
- Content before the chat history can be cached when it stays the same across turns, so content that changes every turn goes in depth-0 entries.

[Lifecycle]
Write lifecycle: persistent in an entry's settings (preset prompts can have it too); it applies only to constant entries at depth, selective entries, and preset prompts with position in_chat. Persistent content adds a copy every turn that stays in the history, for information whose history the AI should see; most entries keep the default single_turn.

[Scripts registering tools]
A card's script can register tools for the AI, which calls them in its replies; calls and results stay in the chat history:
```
SillyTavern.getContext().registerFunctionTool({
  name: 'roll_dice',              // letters, digits, _ and - only
  displayName: '掷骰',
  description: '掷骰子，返回点数',
  parameters: { type: 'object', properties: { sides: { type: 'number' } }, required: ['sides'] },
  action: ({ sides }) => String(1 + Math.floor(Math.random() * sides)),
});
```
Tools are unregistered automatically when the script unloads (the chat changes). The player's tool calling mode must not be off. This is myTavern's own capability, for gameplay that needs fixed results or a lot of reference material, such as dice and gallery lookups; use it only when the author wants it.

[When testing]
- After changing a depth entry or selective entry, swiping to regenerate still uses this turn's old snapshot; to see the change, the author sends a new message or starts a new chat. Constant entries before or after the character definition are evaluated for every request, so regenerating shows them.
- MVU variables are initialized only in a new chat: after changing the initial variables, start a new chat.
- Script changes take effect after that card's chat is opened again.
- Lyra's tools exist only in chats with Lyra. To see how a card actually runs, test it in the sandbox with preview_prompt, playtest and mt-eval, without leaving this chat; when the author has played it themselves, read that chat with read_chat afterwards.

[Export]
When myTavern exports a card, it embeds the bound worldbook in it; players importing it are asked whether to import the embedded worldbook.
