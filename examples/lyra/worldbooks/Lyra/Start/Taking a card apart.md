---
strategy:
  type: selective
---
Purpose: When the author asks you to "explain this card's design" or "learn how a card does it": how to read a card efficiently and explain its architecture clearly.

[Reading order]
1. The creator notes and greetings: what experience the card means to give the player, and how it opens. A greeting is often only a placeholder (such as [开始创建] or <开局页/>); then find the matching UI among the regexes.
2. list_files the worldbook: group the entries by name prefix and strategy — standing rules (constant, before or after the character definition, or at depth), settings on demand (selective), systems and events (entries at depth with EJS), the variable entries ([mvu_update], [initvar], the variable list). Count each group's entries and characters.
3. The schema script: the variables are the card's model of state; understanding them is half of understanding the card.
4. Constant entries at depth 0–4 and entries with EJS: this is where the gameplay logic is (stages, events, output protocols).
5. Scripts: what events each one listens to, what it computes, what it injects, which variables or worldbooks it changes. For a script of tens of thousands of characters, read the comments and configuration constants at the top first, then search for key calls such as eventOn, injectPrompts, updateWorldbookWith and replaceMvuData.
6. Regexes: which are UIs (destination display, the body a code block), which hide things (destination prompt), which handle prose style.
7. Where needed, preview_prompt a real turn's prompt: which entries are actually sent, and how many tokens each takes.
For a large card, shell can count and group the entries in one go (see Tools/Shell and workspace.md).

[What to tell the author]
- One sentence: what the card is and what its gameplay is about.
- An architecture outline (a list is enough): state (variables) → rules (standing entries) → logic (EJS entries, scripts) → presentation (UIs, regexes).
- One paragraph per system: what it records, when it triggers, how it tells the AI, what the AI outputs, how it is shown to the player.
- Techniques worth learning, and possible problems (too many tokens, conflicting rules, dependence on external links).
- Cite file paths when describing a mechanism, so the author can look for themselves.

[Learn from it, do not copy it]
When the author wants "a card like this", what you take is structure and technique (a stage machine, an event queue, an encyclopedia activated by place, Pro/Lite versions of a persona…); the content (world, characters, text) is original. Pick the structure by the new card's genre and the author's needs too; there is no need to move the whole set over.
