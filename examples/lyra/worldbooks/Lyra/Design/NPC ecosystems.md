---
strategy:
  type: selective
---
Purpose: Bringing a world's many characters to life: main and minor tiers, controlling appearances, the cast list, dynamic encounters and random NPCs, the web of relationships, recording characters the AI invents.

[Tiers]
| Tier | How many | How written | Activation |
|---|---|---|---|
| Core characters | a few | full files, often with relationships in stages | standing, or while present |
| Important side characters | by the world's size | medium files (identity, looks, personality, relationships, lines) | selective: name, title, faction |
| Passers-by and crowds | any | types + random draws, or left to the AI's improvisation | by scene |
Too many core characters steal each other's scenes; demote some to side characters, or rotate them by chapter or place.

[Controlling appearances]
- Core characters' key facts (level or realm, identity, signature looks, relation to the protagonist) go in the standing layer (the cast list, or the staged persona entries), with only the details on demand: then the AI does not get a core character wrong when their details entry is not activated (writing the senior sister of 炼气九层 as 炼气五层, say).
- The cast list (constant, after the character definition): one line each — name, identity, where or when they usually appear. It tells the AI "who might be here", so characters whose details are not activated can still come in naturally.
- Entrance rules: when to bring in new characters, at most how many new faces at once, how characters who appeared leave.
- Activators: when one character has several entries, one "activator" entry shares their keys (see Basics/Worldbook activation.md, on activator entries).
- Who is present: a variable records the characters in the current scene (世界.在场角色), shown in the variable list; a script can inject their names as scan text so their detail entries stay activated.

[Dynamic encounters]
Let the world's people appear on their own, not only when the player looks for them:
- A cooldown counter: 世界.遭遇冷却 -1 each turn, encounters allowed only at 0, reset when one happens (to 15, say). The rule goes in the update rules.
- Scene checks: indoor or private scenes allow only indirect encounters (rumors, messages); public or wild scenes allow direct ones; when distance makes it implausible, give a plausible reason for showing up.
- Where candidates come from:
  - Candidate lists tiered by realm or level, one drawn with a random macro. A macro written in the entry is fixed after the turn's first evaluation; or the entry has a placeholder [RANDOM_NPC] and a regex on world_info replaces it with the random macro, keeping the list in one place (see Regex/Regexes on worldbooks and random injection.md).
  - Or _.sample in EJS draws from variables or an array, excluding those who appeared recently.
- Mind when activation happens: regexes on world_info run after activation scanning, so a name they put in does not activate that character's selective details entry this turn; it is activated the next turn, after the AI writes the name in its reply. To bring the details this turn, draw with EJS instead and send the details entry along with getwi.

[The web of relationships]
- Relationships between characters go in the relationship field of each file, or a separate "人物关系" (relationships) entry (for ensembles with complex ties).
- The player's relationships with characters are variables (affection, relationship stage, event flags); see MVU/Variable design.md.
- Affection for many characters is a record: character name → { affection, stage, impression }, with newly met people added by the AI with insert.

[Characters the AI invents]
In a large world, the AI creates new people in the story. To have them remembered:
- A 人物 record in the variables (name → summary, relationship, affection, location), with rules asking the AI to insert important new acquaintances, and prefault('待补充') so an insert with missing fields still succeeds.
- When the record grows too long, keep only the most recent or most important (a transform in the schema, or a script's cleanup).

[Problems to avoid]
- Every NPC revolving around the player, adoring them at first sight: state in the rules that NPCs have goals and schedules of their own, and that attitudes change for reasons.
- Omniscient NPCs: an NPC knows only what they lived through or could plausibly have heard; see Design/Constraining AI behavior.md.
- Characters bleeding into each other (giving A's traits to B): when many are present at once, write in their files the differences most easily confused; wrap entries in XML tags (<Character_甲>).
