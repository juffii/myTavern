---
strategy:
  type: selective
---
Purpose: Iterating on a card once it is made: finding problems by playing, adjusting to feedback, version numbers and changelogs, looking after old saves when the schema changes.

[The iteration loop]
1. Play (playtest, or the author playing) → 2. record the problem (read_chat or the saved playtest turns show what actually happened) → 3. classify it: the prompt was not delivered / the AI did not follow it / the rule itself is unreasonable / a code error → 4. change the smallest thing → 5. test again with the same scene.
Change one kind of problem at a time; change too much and you cannot tell which change worked.

[Common directions of adjustment]
- The AI too timid, the story not moving: add rules that move it actively (counters, events), give NPCs goals of their own.
- The AI too aggressive, firing events at random: add cooldowns and conditions, limit "at most one new event per turn".
- Output too long or too short: when the card's length demands clash with the preset's, agree with the author which one wins.
- Messy variable updates: tighten the check rules, correct with scripts, reduce the variables the AI maintains.
- Too many tokens: turn standing content into on-demand content, recall long rules.

[Version numbers and changelogs]
- The version in character.yaml: a major version for large changes (structure, variables), a minor one for content and fixes.
- The changelog in the creator notes: what this version changed, and whether old saves need a new chat.
- A large card can keep a disabled "[说明]设计文档" (design notes) entry in the worldbook, recording the architecture, what the variables mean, the naming rules: it is not sent to the AI, but whoever changes the card next (you or another author) can quickly see the whole.

[Schema compatibility]
In chats already being played, the variables are stored in each message in the old structure:
- New fields: give them prefault defaults, and old saves get them filled in automatically.
- Renamed or removed fields: the schema drops or rejects the old fields in old saves. Best to remind players in the changelog to start a new chat, or to migrate old fields to new ones with z.preprocess in the schema.
- Changed initial variables: affect only new chats.
