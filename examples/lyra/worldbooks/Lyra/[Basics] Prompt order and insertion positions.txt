---
strategy:
  type: selective
---
Purpose: How the preset decides the prompt's order; where constant, selective and depth entries end up; how depth is counted; single-turn and persistent snapshots; attention; the prompt cache.

[The preset decides the overall order]
myTavern assembles the preset, the character card, the worldbooks and the chat history into the list of messages sent to the AI. The order comes from the preset's prompt list; the card's fields and constant worldbook entries only fill fixed places (markers) in it. A common preset runs roughly from top to bottom:

```
the preset's opening: random content, the model's identity…
World Info (before)   constant entries before_character_definition
Char Description      the character's description
World Info (after)    constant entries after_character_definition
Chat Examples         example dialogue (current cards do not use it)
Chat History          the chat history; entries at depth and selective entries are inserted inside it
closing demands: chain of thought, length, prose style…
```

A preset can put these markers in any order. Write cards for the usual case above, and do not assume the player uses a particular preset.

[Where worldbook entries end up]
- constant + before_character_definition / after_character_definition: into the preset's matching marker, evaluated again for every request. All entries of one marker are sorted by position.order and joined with line breaks into one message.
- constant + at_depth: inserted into the chat history by depth; see below.
- selective: once activated by its keys, always inserted at depth 0 of the chat history, after this turn's user input. position.role (default system) and lifecycle can be set; position.type and depth have no effect on selective entries (except outlet). Several selective entries activated together are ordered by position.order, smallest first.
- before/after example messages and before/after the author's note are rarely useful; avoid them.
So: content that must sit in a particular place (the world overview, the main characters, the output format, the variable list) is constant; content needed only when mentioned (side characters, places, items) is selective, and follows right after the user input that mentioned it.

[How depth is counted]
Depth counts messages — the chat history that exists when this turn starts generating:

```
……
depth 3
the third message from the end
depth 2
the second from the end (usually the previous AI reply)
depth 1
the last message (this turn's user input)
depth 0
the AI reply being generated now
```

One AI reply, with its tool calls and their results, counts as one message. The insertion point is fixed at the turn's first generation; later tool steps, continue and regenerate do not move it.

[One snapshot per turn]
Entries at depth and selective entries are evaluated (macros replaced, EJS run) at the turn's first generation, and the result is kept: the turn's tool steps, continue and swipes reuse it, and changes to entries or variables take effect from the next user input. The entry's lifecycle decides what happens in later turns:
- single_turn (default): present only in this turn; the next turn evaluates and inserts it again (a selective entry has to be activated again). In effect it always sits at its depth. For the current state, reminders and format emphasis — the great majority of entries.
- persistent: each turn adds a copy, and earlier turns' snapshots stay where they were in the history. For information the AI should see the history of, such as the time and place of each turn; the cost is tokens that grow with the chat. Use it only when needed.
Constant entries before or after the character definition ignore lifecycle: they are evaluated again for every request.

[Attention]
Models pay more attention to the start and end of the prompt. The longer the chat, the further the character definition and its neighbors are from the end, while depth entries stay close to the end and weigh more.

But do not put a lot into depth 0/1. With thousands of characters of rules after the last AI reply, the AI loses track of the story; when a character has grown in the story but depth 0 still holds their starting persona, the AI is pulled back. Instead:
- long settings, rules and the full output format go before or after the character definition (unchanging, so they can be cached);
- depth 0/1 holds only short reminders or format emphasis (for example "the reply must end with <UpdateVariable>"), so the AI recalls the full content above;
- the current state (such as the variable list) goes at depth 0/1, so the AI knows it belongs to the latest story rather than sitting between two old replies.
Selective entries are fixed at depth 0, which is already near the end, so write them tight as well.

[The cache]
myTavern lets the model use its prompt cache as much as it can: the part of this turn's request that is the same as the start of the previous turn's is read from the cache, faster and cheaper; from the first difference on, everything is processed again. So keep each turn's changes at the end of the prompt:
- Before or after the character definition: this is early, and a change here means the character definition and the whole chat history after it are processed again. Put only content that stays the same across turns here. Do not put: EJS reading variables that may change between turns (numbers, the current time and place, who is present, an event queue, cooldown counters), randomness (_.random, {{random}}, {{roll}}), macros such as {{time}}, MVU's variable list. Content that changes only when the story's stage changes (a persona by stage, the current chapter) does little harm here.
- Depth 0: everything that changes every turn goes here (single_turn). It comes after this turn's user input, which is new anyway, so no extra cache is lost.
- Depth 1 or more (single_turn): the entry moves to a new place each turn, so the chat history after where last turn's copy was is processed again — at depth N, roughly N more messages every turn (long AI replies included). So do not put long rules at a position such as depth 4: the full content goes before or after the character definition, and depth 0 holds one line for the AI to recall it. Keep content that truly must sit at depth N short.
- Persistent entries at depth stay where they were and do not hurt the cache, but each turn adds a copy and the tokens grow with the chat.
- A new constant entry with no position goes before the character definition; position.type at_depth with no depth means depth 4. For entries with EJS, randomness or changing macros, write position: { type: at_depth, depth: 0 } explicitly.
- A prompt regex (destination prompt) with min_depth or max_depth changes what it sends for a message in the turn that message crosses that depth, and everything from that message on is processed again. Give such regexes no depth, or only a small one (such as min_depth 1–2); display-only regexes are not affected.
- playtest reports the cache from its second turn on ([Cache]): where the first difference is and which entry it comes from.

[Order within one place]
- Entries at the same depth are sorted by position.order, larger lower down; with equal order, from top to bottom: assistant, user, system role. Preset prompts with position in_chat take part in this sort, usually with order 100: entries that must follow right after the user input (the variable list, the output format) use an order below 100; those that must come after the preset's demands, closest to the end, use one above 100.
- Entries of different worldbooks are mixed by order value, so a group of entries that must stay together had better share one unusual order value (such as 1430, not common ones like 100 or 999).
- Each depth entry and each selective entry is a separate message, never merged with its neighbors. Make each entry complete in meaning by itself, not readable only next to its neighbors.
