---
strategy:
  type: selective
---
Purpose: prompt order, where entries go, depth, per-turn snapshots and lifecycle, order at one depth, the prompt cache

Every request myTavern sends is a list of messages built from the preset, the character card, the persona, the active worldbooks, the author's note, extension and script injections, and the chat history. This page describes how those pieces are put together, and where myTavern does it differently from SillyTavern.

## The preset decides the order

The prompt follows the preset's prompt list from top to bottom (Usage/Prompts/Presets.md). Most entries in that list are the preset's own prompts. The markers among them are placeholders that are filled from elsewhere: the character card's fields, the persona, the worldbooks and the chat history. A typical preset is ordered like this:

```
main prompt and other preset prompts
World Info (before)     constant entries positioned before_character_definition
Char Description, Char Personality, Scenario
World Info (after)      constant entries positioned after_character_definition
Persona Description
Chat Examples
Chat History            entries at a depth, selective entries and in-chat prompts are inserted here
preset prompts after the history
```

Presets can put the markers in any order. All the entries of one World Info marker are sorted by their order value and sent together as one message.

## Where worldbook entries go

A constant entry positioned before or after the character definition goes into the matching World Info marker and is evaluated again for every request. A constant entry positioned at_depth is inserted into the chat history at its depth, with its role. Entries positioned before or after the example messages go around Chat Examples, and entries positioned before or after the author's note go around the author's note. An outlet entry is not sent by itself; its content appears wherever a prompt or entry uses {{outlet::name}}.

Selective entries, the ones activated by keywords, behave differently in myTavern: wherever they are positioned, they are always inserted at depth 0, right after the latest user message, using their role and lifecycle (outlet entries excepted). Picture entries attach their picture to a user message at their place (Usage/World Info/Folders, entry types and images.md).

## How depth is counted

Depth counts messages back from the end of the chat history as it stands when the turn begins. Depth 0 is after the last message, which is this turn's user input; depth 1 is just before that message; depth 2 is before the message before it, and so on. An AI reply counts as one message together with its tool calls and their results. If a depth goes past the start of the history, the insertion goes at the start. The insertion point is fixed when the turn first generates, so tool steps, continue and regeneration within the turn do not move it.

## One snapshot per turn

Entries at a depth, selective entries and in-chat preset prompts are evaluated (macros expanded, templates run) when the turn first generates, and the text that was sent is kept with the turn. Tool steps, continue, swipes and regeneration in the same turn reuse it. A change to such an entry, or to a variable it reads, therefore shows only from the next user message. The snapshots are saved in the chat, so reloading the page or branching from an old message restores them.

What happens in later turns depends on the lifecycle. With single_turn, the default, the content belongs only to its own turn: the next turn evaluates the entry again (and a selective entry must be activated again). With persistent, the copies stay where they were in the history. An in-chat preset prompt adds a new copy each turn, so the AI sees how the content changed over time. A worldbook entry is added once: while the history still holds its copy, activating it again adds nothing and does not evaluate it again, so its text stays as first sent. The lifecycle is set on the entry or the in-chat preset prompt.

Relative preset prompts and constant entries before or after the character definition have no lifecycle: they are evaluated for every request. The author's note, the character's note, persona descriptions at a depth, and script injections keep SillyTavern's behavior and are inserted at their depth for every request.

## Order at one depth

When several entries and in-chat preset prompts land at the same depth, they are sorted by their order value, larger values lower down. With equal order values, assistant messages come first, then user, then system. Each one is a separate message and is never merged with its neighbors, and entries from different worldbooks mix by order value.

## The prompt cache

Providers can reuse the part of a request that is identical to the start of the previous request, which is cheaper and faster. From the first difference on, everything is processed again. Where content changes from turn to turn therefore matters:

- Content before the chat history that changes every turn, such as templates reading variables or macros like {{random}}, {{roll}} and {{time}}, makes the whole history after it be processed again.
- Content at depth 0 comes after this turn's user input, which is new anyway, so nothing extra is lost.
- A single_turn insertion at depth n moves each turn, so roughly the n messages after its old place are processed again.
- Persistent insertions stay where they are and do not break the cache, but they add tokens as the chat grows.
- A prompt regex with min_depth or max_depth changes a message when it crosses that depth.

Context Manager predicts the cache hit of the next request (Extensions/Context Manager.md).

## Seeing what was sent

A reply's Prompt button shows each part of the request with its token count, the raw request, and how it differs from the previous request. An entry's Activation log explains why it did or did not activate. When Tavern Helper is installed, its prompt viewer shows the request too.
