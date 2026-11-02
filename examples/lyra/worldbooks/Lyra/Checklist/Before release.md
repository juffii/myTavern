---
strategy:
  type: selective
---
Purpose: A checklist before a card is delivered or released: structure, prompts, variables, regexes, UIs, openings, documentation, and the final playtest.

[Structure]
- [ ] check the whole card (with its worldbook): no errors; every warning read and judged harmless.
- [ ] The card is bound to its worldbook; entry names are consistent and the ranges of order values sensible; separator entries and entries read only through getwi are disabled.
- [ ] No leftover test entries, TODOs or "omitted here".

[Prompts]
- [ ] preview_prompt a typical turn: the standing content's tokens are reasonable; the entries that should be activated are, and none that should not are pulled in.
- [ ] The cache: nothing that changes every turn before or after the character definition; entries that change every turn at depth 0; single-turn entries at depth 1 or more, and prompt regexes with depths, only where truly needed, with small depths. playtest's [Cache] from turn 2 confirms it.
- [ ] Depth 0 holds only the current state, formats and short reminders; long rules sit somewhere unobtrusive and are recalled.
- [ ] No obvious conflicts between rules, or with common presets.

[Variables (MVU cards)]
- [ ] The schema is idempotent (check checks) and parses every opening's initial variables.
- [ ] The variable list, update rules and output format are all there, with [mvu_update] in the right names; the three update regexes are present.
- [ ] Every variable that changes has an update rule or a script maintaining it, and no variable is managed by two sides at once.
- [ ] Every event can leave the queue (its mandatory_patch has a remove).

[Regexes]
- [ ] Every regex tested with try_run (including the unclosed case).
- [ ] Hiding regexes have destination prompt, UI regexes destination display; UI regexes have a sensible max_depth.

[UIs]
- [ ] Usable at 360px wide (measured with mt-eval); readable in both light and dark themes.
- [ ] No errors while variables are not initialized; actions allowed only in the latest message.
- [ ] External resources (CDNs, images) are reachable, and listed in the creator notes.

[Openings]
- [ ] Each greeting played for a turn (playtest greeting), with correct initial variables.
- [ ] The greetings show the intended prose style and format.

[Playtest]
- [ ] playtest 3 turns or more with the author's play preset: complete formats, correct variable changes, events that trigger and settle, UIs that render, no script errors.
- [ ] At least one edge state tested (built with variables: near death, a stage change, a counter running out).

[Documentation]
- [ ] Creator notes: how to play, how to start, the recommended preset and parameters (maximum reply length, tool call settings), the scripts that must be allowed, known problems, version and changelog.
- [ ] The version in character.yaml is updated.
