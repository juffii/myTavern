---
strategy:
  type: selective
---
Purpose: Building a world the AI can use steadily: what the overview contains, the levels of setting (continent–region–place, factions, characters, history, terms), consistency and controlling information.

[The overview (standing)]
The world's premises the AI must know every turn, written as conclusions. Aspects worth considering (take what fits):
```yaml
世界观总纲:
  世界: 名字、时代、科技/魔法水平、整体基调
  核心设定: 这个世界最独特的几条规则（修炼体系、能力来源、灾变）
  力量体系: 等级名称和大致含义（细节放到按需条目）
  主要势力: 一句话一个，标出敌友关系
  地理: 大区域列表，一句话一个
  通用常识: 货币、语言、历法、交通、通讯
  禁忌与限制: 世界里不能发生的事（防止 AI 乱写）
```
Every name the overview mentions should have an on-demand entry that develops it (or truly need only that one line). An overview full of names activates those entries through recursion every turn unless it has recursion.prevent_outgoing.

[On-demand entries (selective)]
- Places: where (which region), how it looks and feels, who and what one meets there, how dangerous, where it leads.
- Factions: stance, strength, leaders and important members, territory, relations with other factions, where the player may cross paths with them.
- Characters (side characters): see Design/Characterization.md and Worldbooks/Writing entries.md.
- Items, techniques, skills: effect, cost, rarity, how obtained.
- History and events: when, what happened, the effects, what remains now.
- Terms: one sentence of explanation; the key is the term itself.
What each kind can cover: Worldbooks/Writing entries.md; organizing many of them: Worldbooks/Organizing large worldbooks.md.

[Levels and maps]
- Use the levels "continent → region → city/landmark → particular place", one entry or a group per level; a place entry names its parent, so the AI can reason about distance and travel.
- Keep the current place in a variable (世界.当前地点); the place name can be injected as scan text so the place's entry is activated every turn by itself (see the scan-only injection in Tavern Helper/API - generation and injection.md).
- Travel and distance need rules (means, speed, how many days), or the AI moves characters across continents in an instant.

[Consistency]
- Define each fact in one place, and refer to it by name elsewhere. When two places say it differently, the AI mixes them.
- Unique names: two entries' keys must not contain one another ("青云" and "青云宗"), or they are activated together.
- Write "what it is not": where the AI tends to fall into the usual tropes, say so explicitly ("本世界没有飞剑，修士靠阵法传送" — this world has no flying swords; cultivators travel by formations).

[Controlling information]
- Secrets the player and characters should not know are marked as hidden, with the rules stating under what conditions they are revealed. Or EJS sends them only at a certain story progress.
- Against omniscience: the characters the AI plays know only what they should; see Design/Constraining AI behavior.md.

[Fan cards]
- Fix the point on the timeline first: what happens later in the original cannot be treated as known fact.
- With a large original: keep the overview to the core, make characters and places on-demand entries, and break the main plot into outlines activated by progress.
- State adaptations that differ from the original explicitly, or the AI follows the original as it remembers it.
