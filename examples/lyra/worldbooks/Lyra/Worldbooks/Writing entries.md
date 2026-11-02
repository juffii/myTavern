---
strategy:
  type: selective
---
Purpose: What the common setting entries (world overview, places, factions, side characters, items and techniques, terms, historical events, plot outlines) can cover, and their activation and position settings.

What follows are aspects worth considering, not required fields: pick what is useful for this card's genre and gameplay, leave out what is not, and add what is not listed here.

[World overview (constant, before the character definition)]
The premises the AI needs every turn: the world and its tone, the few most distinctive rules, the rough levels of the power or ability system, a one-line overview of the main factions and geography, and where the AI tends to fall into clichés ("this world has no…"). Details go into entries on demand; the overview holds only conclusions. How to write it: Design/Worldbuilding.md.

[Places (selective; keys: place names, other names)]
Where it is (which region it belongs to, where it leads), how it looks and feels, who and what one meets there, what dangers or chances it holds. "What happens here" is usually more useful than its history.

[Factions (selective; keys: the name, short names, emblems)]
Stance and aims, strength and size, important people, territory, relations with other factions, where they may cross the protagonist's path.

[Side characters (selective; keys: name, title, affiliation + position)]
Identity, one or two memorable features of appearance, personality (contrasts included), the way they talk, what they want, their relations with the protagonist and others, and secrets with how long to keep them. For core characters, see Design/Characterization.md.

[Items, techniques, skills]
The effect, the cost or limits, how rare it is, how it is obtained.

[Terms]
A sentence or two: what it is and what it means in this world. The key is the term itself.

[Historical events]
What happened, what it left behind, what traces can still be seen, who remembers.

[Plot outlines (fan cards and the like; selective, or activated by a script)]
The key points in order (what happens, who is involved, where), plus the ending and its consequences. Write points, not full dialogue: this is the skeleton the AI improvises on.

[Format]
- Wrap each entry in a named tag (<Location_name>…</Location_name>, <Character_name>…): selective entries are all inserted at depth 0, and the tags let the AI tell where each one ends, which also keeps characters from bleeding into each other.
- Fields (YAML) or prose both work; keep one book consistent.

[Default settings]
| Kind | strategy.type | position | recursion |
|---|---|---|---|
| Overview, core rules | constant | before/after_character_definition | prevent_incoming, prevent_outgoing |
| Places, factions, characters, items, terms | selective | (selective entries are fixed at depth 0) | prevent_incoming; allow outgoing only when a chain is wanted |
| Rules, the full format description | constant | before/after_character_definition | both on |
| Current state, stages, events, reminders (changing with variables) | constant | at_depth, depth 0 | both on |
| Read only through getwi | any | any | enabled: false |
