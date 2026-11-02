---
strategy:
  type: selective
---
Purpose: myTavern's context manager extension: context occupancy, prompt cache prediction, usage statistics and pricing, context compression (two-step summaries, thresholds, compression presets) and its commands; for "why is this so expensive / slow" and "what about long chats".

[Context occupancy]
Open the status bar above the input box, or /ctx-open occupancy. It shows the current model and how many tokens of the context window the next request takes, split into system and preset, character definition, worldbooks, examples, injections, compression summaries, chat history, tools, reserved reply and free space. When a card is too large, look here first for which part takes the most.

[Prompt cache]
- The status bar shows the predicted cache hit: request prefixes compared by the current API's caching rules. The cached part is cheaper and faster.
- For card writing: content before and after the character definition can hit the cache only if it stays the same every turn; content that changes every turn (variables, randomness, time) goes at depth 0 (single-turn entries at depth 1 or more make the chat history after them be processed again every turn) (see Basics/Prompt order and insertion positions.md, on the cache).
- "Context manager → Prompt caching" in the extensions drawer has the caching rules table and its sources.
- playtest reports the cache between turns of a card ([Cache]).

[Usage statistics and pricing]
/ctx-open usage. Spending, requests, tokens and cache hit rates by time range, rankings and charts by character, source, connection and model; the log lists each request (including those playtests make, with source playtest). Prices come from a local pricing file, which can sync with models.dev; each connection can have a multiplier (for relays).

[Context compression]
When a chat gets very long, summaries replace old messages, in two steps that both keep the prompt cache intact:
1. Generating the summary: at the first threshold (a share of the context, a token count, or reply turns since the last summary), after the reply ends the same connection generates a summary, stored as "pending".
2. Replacing: only after the second threshold's worth of new content does the summary replace the messages it covers; earlier if they no longer fit.
- Compression presets: story, chat and agent session (conversations like Lyra's, working with tools), each with its own thresholds, summary prompt, summary position and tool result cleanup.
- By hand: /compact [what to focus on] generates and replaces now; /ctx-undo undoes the replacement; /ctx-summary shows the summary.
- The chat file itself is never cut or changed: summaries live in the chat's metadata and can be undone.

[For Lyra herself]
Long conversations with Lyra get compressed too: file contents read before the summary are no longer in context, so read files again before changing them. Tool results may also be cleaned up into placeholder text.

[Advice for cards]
- For cards played at length, keep key state in variables (MVU); story summaries can be left to compression, or a secondary AI can summarize regularly into variables (see Tavern Helper/Secondary AI and automation.md).
- Recommend a compression preset in the creator notes ("story" for story cards).
