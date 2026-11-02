---
strategy:
  type: selective
---
Purpose: What to do when the author says "the AI ignores the setting", "variables do not update", "the UI does not show" or "there is an error": the steps and the common causes.

[The general steps]
1. Get the facts: which card, which preset and model, which turn went wrong, what was expected, what happened. Look for yourself where you can: read_chat reads that chat (variables: true shows the variables).
2. Reproduce it: preview_prompt shows the prompt that turn sends; playtest plays a turn or two with the same preset. The saved turn files (workspace/playtest/<card>/) hold the full reply and request.
3. Locate it: was the prompt never delivered (an entry not activated, removed by a regex, EJS failing), delivered but not followed by the AI (attention, conflicting rules, an unclear format), or followed but broken afterwards (a regex, MVU parsing, UI code)?
4. After the fix, test the same way again: confirm it is fixed and nothing else broke.
State the cause only once a tool has shown it; until then, say what you suspect and how you will check.

[The AI ignores the setting]
- preview_prompt with match: is that part of the setting in the prompt, in which message, how far from the end?
- Not there: the selective entry's keys did not match (look at the scan depth and how the keys are written), the entry is disabled, an EJS condition is false, or the preset lacks the worldInfoBefore/worldInfoAfter marker.
- There, but too far from the end or drowned out: add a short reminder at depth 0 for the AI to recall it (see Basics/Prompt order and insertion positions.md); do not move the whole rule into the chat history (depth 1 or more), which costs several re-processed messages every turn.
- Rules contradict each other: search for other entries on the same subject; the preset may also have conflicting demands (prose style, length, chain of thought).
- The character snaps back to their starting persona: a full persona sits at depth 0/1, or the persona has no stages.

[Variables do not update, or update wrong]
- read_chat: does the AI's reply contain <UpdateVariable> and <JSONPatch>? If not, the output format was not delivered or was ignored: add an emphasis of the output format at depth 0 (see MVU/Variable prompts.md).
- There, but the variables did not change: a wrong path (an extra symbol in a Chinese path, a wrong level), a wrong type, or the schema refused it. Run the schema with try_run on the values the AI actually wrote.
- Script errors: playtest lists scripts' errors and warnings under [Problems].
- Only under some presets: the preset's chain of thought or format demands crowd out the update block, or the preset's regexes remove it.

[The UI does not show, or shows as code]
- The replacement is not wrapped in ```, or the code block contains none of <body, <head>, html>: it only shows as text.
- The regex's destination is the prompt instead of the display; or it has max_depth, so older messages do not render (on purpose).
- The placeholder never appears: MVU did not process this reply (variables not initialized, the MVU script not running), or the AI did not output the agreed tag.
- Errors inside the UI: check checks the <script> syntax; playtest's [Problems] has runtime errors. mt-eval can render the UI and read its errors and layout.

[Every turn is expensive and slow (low cache hits)]
- preview_prompt: is there EJS reading variables, a random or time macro, or the variable list before or after the character definition? When it changes, everything after it is processed again.
- Single-turn entries at depth 1 or more, and prompt regexes with a depth limit, make the last few messages be processed again every turn.
- The fixes are in Basics/Prompt order and insertion positions.md, on the cache. Random and time macros in the preset are not the card's; just tell the author.

[Errors]
- "EJS compile failed": the entry's content is sent to the AI as it is. check finds which entry; common causes are unmatched <% and %> and backticks in template literals.
- "Final prompt and tools exceed the context budget": the prompt is longer than the preset's context; reduce the standing content or raise the context.
- Script-related: the log viewer in the Tavern Helper settings has the full log; playtest sums it up too.

[Problems of myTavern itself]
When it is not the card but myTavern's settings, connections or extensions, read myTavern/FAQ.md and the matching entry in myTavern/.
