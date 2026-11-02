---
strategy:
  type: selective
---
Purpose: Organizing worldbooks of dozens to hundreds of entries: naming, ranges of order values, wrapping tags (opening and closing entries), separator entries, key design, recursion settings, upkeep.

[Naming]
Entry names are how the author and you find things, and what list_files match and search go by. Settle one scheme for the whole book:
- Folders: in myTavern a book's entries can sit in nested folders (worldbooks/<book>/<folder>/<entry>.<type>, stored in each entry as mytavern.folder); they only organize the editor and the file tree. SillyTavern shows the book flat, so for a card played there, names still need to read and sort well on their own.
- Category prefixes: [系统], [规则], [事件], [地点], [势力], [人物], [物品], [剧情]……; or emoji prefixes (📍places, 👥factions, 👤characters, 📚encyclopedia, 🎬plot), or both (category + region). Use the card's language.
- Numbers for what must come first ("00_世界观总纲", "01_叙事规则").
- Variant suffixes: [Lite]/[Pro] (lean/full versions), (简)/(繁).
- For MVU: names containing [mvu_update] (only for variable-update requests), [mvu_plot] (only for story requests), [initvar] (the initial variables); see MVU/Overview and setup.md.

[Ranges of order values]
Entries in one position are sorted by position.order. Give each kind of content a range, for example:
| Range | Content |
|---|---|
| 0–99 | before the character definition: the opening tag, the world overview |
| 100–199 | world details, regions (selective) |
| 200–299 | factions, history |
| 300–499 | characters |
| 900 | the closing tag |
| 1000–1499 | depth 0: the variable list, stage broadcasts, system rules, events |
| 1400–1499 | depth 0: the output protocol, format emphasis (last) |
Entries of different worldbooks are mixed by order value, so unusual values (1030 rather than 100) reduce clashes with the player's other books.

[Wrapping tags: opening and closing entries]
When a group of entries is wrapped in one tag in the prompt, the AI understands more easily that "all of this is the world":
- the opening entry: constant, before_character_definition, order 0, content <World_Lore>
- the entries in between: order 1–899
- the closing entry: constant, before_character_definition, order 900, content </World_Lore>
In myTavern selective entries are inserted at depth 0, outside this position, so each selective entry uses a tag of its own (<Location_拉古那城>…).

[Separator entries]
In a long list, disabled empty entries can serve as group titles ("—— 地点 ——") that make the book easier to browse in the worldbook editor. They are disabled and do not affect the prompt.

[Designing keys (selective)]
- Keys are "words that will appear in the conversation": names, other names, short names, titles, emblems — not the entry's title itself.
- For a character: their real name, nicknames, titles, affiliation + position ("广寒宫圣女"). Avoid words that are too broad ("圣女" matches every saintess).
- Avoid keys contained in one another, which activate the wrong entries: "青云" matches "青云宗"; use a regex key such as /青云(?!宗)/ where needed.
- Places by level: a sub-place's keys include its own name; the parent region's entry need not be activated whenever a sub-place is mentioned.
- Use an activator to share one set of keys among a group of entries (see Basics/Worldbook activation.md).
- For activation driven by state (the current place, the current chapter, who is present), do not count on the AI mentioning it in its reply: inject those names with a script as text only for scanning (see Tavern Helper/API - generation and injection.md), or getwi them directly with EJS.

[Recursion]
- Encyclopedia entries usually get recursion: { prevent_incoming: true, prevent_outgoing: true }, so the names one entry mentions do not set off a chain of activations and the tokens do not get out of hand.
- Where a chain is wanted (a character's entry bringing in their faction's), allow it for that entry alone, and keep the depth of the chain in check.
- System, rule and variable entries always have recursion off (their content mentions many names).

[Upkeep]
- Before renaming or deleting an entry, search for other entries, EJS (getwi) or scripts that use its name.
- Now and then, preview_prompt a few typical scenes and look at what is activated and the tokens: are entries that should not be there coming along?
- A large book can be split: the main book bound to the card, and optional expansion books (an NSFW expansion, DLC story) that players add as additional worldbooks themselves.
