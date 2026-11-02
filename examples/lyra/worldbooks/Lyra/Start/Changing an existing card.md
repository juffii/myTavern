---
strategy:
  type: selective
---
Purpose: Changing, extending or fixing an existing card (especially someone else's large one): learn the structure first, keep changes as small as possible, lose none of what it does.

[First learn what is there]
1. list_files characters/<card>: the greetings, regexes, scripts and the bound worldbook.
2. list_files worldbooks/<book>: with many entries, look at names, strategies, positions and sizes first, in batches with match if needed.
3. Find the core: the schema script, the variable list, update rules and output format, the stage or system entries (constant entries at depth 0–4, entries with EJS), the greetings. Read these before the content entries.
4. Trace key names with search: a variable (such as 主角.好感度 or 进程.阶段), a tag (such as <status> or <UpdateVariable>), an event name — in which entries, regexes and scripts it appears. Always do this before renaming or deleting anything.
5. Read large files (UI regexes and scripts of tens of thousands of characters) in parts with read_file offset/limit, after finding the place to change with search.
For counting and cross-checking across a whole card, a script through shell is often quicker than many reads (see Tools/Shell and workspace.md).

[Principles for changes]
- Keep the original author's style and structure: naming, entry format (YAML or prose), ranges of order values, the language and style of the text.
- Keep the change as small as possible: when editing a few sentences with edit_file does it, do not rewrite the whole thing; do not "improve" parts the author did not mention — list suggestions separately and ask.
- Be especially careful with the schema: existing chats store their variables in the old structure, and removing fields, changing types or renaming all affect old saves. Keep compatibility with prefault where needed, or tell the author in the creator notes that a new chat is needed.
- Before deleting, merging or largely rewriting what the author wrote, explain why and get their agreement.

[Lose nothing]
Before rewriting, trimming or merging entries, list everything they do now (including what the author asked for in earlier turns), and check each item after the change; tell the author about anything removed on purpose. After changing one place, confirm with search that whatever refers to it still matches.

[Verify the change]
- check the whole card.
- A prompt changed: preview_prompt to see the changed part in the prompt. Variables or rules changed: playtest a turn or two and look at the variable changes.
- Report which files changed, what changed in each and why, and what the author needs to do (for example, start a new chat for it to take effect).
