---
strategy:
  type: selective
---
Purpose: active books, strategies, keywords, scan depth, recursion, groups, timed effects, filters, global settings

A worldbook (World Info, or lorebook) is a collection of entries that are added to the prompt when they are relevant. This page covers which books take part in a chat and how an entry decides whether it is active. Where active entries end up in the prompt is in Usage/Prompts/How the prompt is assembled.md.

## Which books are active

Several books can be active in a chat at once: the global worldbooks chosen in the World Info panel ("Active World(s) for all chats"), the character card's primary and additional lorebooks, the chat's own lorebook, and the lorebook linked to the persona. All of them are scanned together. /world <name> switches a global book on or off from the input box.

## Strategy

Each entry has a strategy. A constant entry (blue) is always active. A normal, or selective, entry (green) is active when one of its keywords appears in the scanned text; without keywords it never activates by scanning. A vectorized entry (link) is activated by Vector Storage when the recent messages are similar to its content (Extensions/Vector storage.md).

In every case the entry must also be enabled and, when Use Probability is on, pass its Trigger % roll, which is 100 by default.

## Keywords

Primary Keywords are plain text or regular expressions written /pattern/flags, and any one of them is enough. The Optional Filter adds secondary keywords with a logic: AND ANY requires at least one of them as well, AND ALL requires all of them, NOT ANY requires none, and NOT ALL requires at least one to be missing. Case-Sensitive and Whole Words can be set per entry and otherwise follow the global settings. Additional Matching Sources let the entry also match against the character's description, personality, scenario, persona description, character's note or creator's notes.

## What is scanned

The scan looks at the last few messages, as many as the Scan Depth says (globally, or per entry), after macros and prompt regexes have been applied to them. Include Names adds the speakers' names. Text that extensions or scripts inject for scanning is scanned too.

## Recursion

With Recursive Scan on, the content of the entries that were activated is scanned again for more keywords, and this repeats until a pass activates nothing new or Max Recursion Steps is reached. Three entry settings control this. Non-recursable means only the chat itself can activate the entry, Prevent further recursion means the entry's content activates nothing else, and Delay until recursion makes the entry activate only from a given recursion step on.

## Inclusion groups

Entries that share an Inclusion Group label compete with each other: of those activated together, only one is kept. An entry with Prioritize wins, highest order first; otherwise the winner is drawn at random by Group Weight, or with Group Scoring, the entry that matched the most keywords wins.

## Timed effects

Timed effects count messages in the current chat. Sticky n keeps an entry active for the next n messages after it activates, Cooldown n stops it from activating again for n messages, and Delay n prevents it from activating until the chat has at least n messages. Regenerating or deleting messages rolls back the effects those messages started.

## Filters

"Filter to Characters or Tags" limits an entry to certain characters' chats, or excludes them. "Filter to Generation Triggers" limits it to certain kinds of generation: normal, continue, impersonate, swipe, regenerate or quiet.

## Global activation settings

The World Info panel's activation settings apply to all books:

| Setting | What it does |
|---|---|
| Scan Depth | how many recent messages are scanned |
| Context %, Budget Cap | the most tokens activated entries may take (a cap of 0 means no cap); entries that do not fit are dropped by order, unless they ignore the budget |
| Min Activations, Max Depth | keep scanning further back until this many entries are active, up to Max Depth messages |
| Max Recursion Steps | the most recursion passes |
| Insertion Strategy | Sorted Evenly, Character Lore First or Global Lore First |
| Include Names, Recursive Scan, Case Sensitive, Match Whole Words, Use Group Scoring | the defaults described above |
| Alert On Overflow | warns when entries are dropped for the budget |
