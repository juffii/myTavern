---
strategy:
  type: selective
---
Purpose: How regexes with source world_info work, and using them to keep random lists in one place and apply uniform replacements to entries (random NPCs, random events, switches per entry).

[Regexes with source world_info]
A regex with source { world_info: true } applies to worldbook entries' content: when an entry is activated and about to go into the prompt, its content goes through these regexes first. Like prompt regexes, they do not change the entry itself.
Timing: they run after activation scanning, so the replaced text does not trigger other selective entries in this turn (to trigger them, use EJS getwi or a script injecting scan text).

[Use 1: random lists (random NPCs, say)]
Write a placeholder in entries, and a regex replaces it with a random macro, with the list kept in the regex:
```
regex/随机NPC-低阶.txt
---
find_regex: '\[RANDOM_NPC\]'
source: { world_info: true }
destination: { display: false, prompt: true }
---
{{random::沈烬::白芷::顾清晏::云笙::陆小满::韩七}}
```
In an entry: "抽取并安排偶遇【[RANDOM_NPC]】……".
- The macro is expanded after the replacement, so one pick each time the entry goes into the prompt. In an entry at depth, the pick happens at the turn's first generation and regeneration reuses it; in an entry before or after the character definition, every request picks again.
- One placeholder used in many entries keeps the list in one place.
- To avoid repeating the last pick, use EJS instead (_.sample excluding those who appeared recently, recorded in a variable).

[Use 2: replacing terms uniformly]
Entries use a placeholder or an old name throughout, and a regex replaces it with the current version's term before sending (simplified/traditional characters, a concept named the same in two worlds).

[Use 3: control by message depth]
These regexes can have min_depth / max_depth; for an entry at depth, the depth is the entry's own. That lets one entry behave differently at different depths (rarely used).

[Watch for]
- A worldbook regex with destination display means nothing (entries are not shown): always use prompt.
- The {{random}} macro gives a different result each time it is evaluated: in a constant entry before or after the character definition it breaks the prompt cache. Random content goes in entries at depth 0.
- Randomness that EJS can do is better in EJS (clearer logic, weights and exclusions); a regex placeholder's advantage is a list in one place, friendly to authors who do not know EJS.
