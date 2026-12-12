---
strategy:
  type: selective
---
Purpose: context occupancy, prompt cache prediction, usage statistics and pricing, context compression

Context Manager is myTavern's own extension for keeping track of the context: how full it is, how much of each request the provider can take from its cache, what the requests cost, and, in long chats, summarizing old messages so the chat keeps fitting.

## Context occupancy

The status bar above the input box shows the current model and how much of the context window the next request will take. Opening it, or /ctx-open occupancy, breaks this down by part: system and preset prompts, the character definition, worldbooks, examples, injections, summaries, chat history, tools, the space reserved for the reply, and what is left free.

## Prompt cache

The status bar also predicts the cache hit of the next request by comparing it with the previous one under the connection's caching rules. Cached input is cheaper and faster. The caching rules of each provider, with their sources, are listed under Extensions → Context Manager → Prompt caching, together with each connection's cache lifetime; for connections that take the lifetime in the request, the preset's Prompt cache lifetime sets it. With the long lifetime on Claude (direct or through OpenRouter), only the prefix the next turn sends again unchanged is cached for an hour: up to the latest user message, or up to the attached entries after it that the next turn keeps. The breakpoints after it (entries of this turn only, tool steps, sections after the chat history) are cached for five minutes, which costs 1.25 times the input price to write instead of 2 times; only this turn's tool steps and regenerations read them. A cache renewal there sends the request only up to the last hour-long breakpoint, since the five-minute part has expired by then and the next turn does not read it. What breaks the cache is described in Usage/Prompts/How the prompt is assembled.md.

## Usage statistics and pricing

/ctx-open usage shows spending, requests, tokens and cache hit rates over a chosen time range, ranked and charted by character, by source (chat, tools' tabs, compression, vectors, extensions, agent), by connection and by model, with a log of every request. Prices come from a local pricing file that can be updated from models.dev, and each connection can have a price multiplier, for example for a relay service.

## Context compression

In a long chat, compression replaces old messages with a summary, in two steps arranged so that the cache is not broken more than necessary. When the first threshold is reached (a share of the context, a number of tokens, or a number of replies since the last summary), the same connection writes a summary of the older messages after a reply has finished, and the summary is kept as pending. Only once the second threshold's worth of new content has been added does the summary take the place of the messages it covers, or earlier if those messages no longer fit.

Compression presets for stories, for conversations and for agent sessions (chats that work with tools) each set the thresholds, the summary prompt, where the summary goes, and how old tool results are cleared.

/compact [focus] summarizes and replaces at once, optionally focusing on a topic. /ctx-apply applies a pending summary, /ctx-undo undoes the last replacement, /ctx-summary shows the current summary, /ctx-stats shows statistics, and /ctx-open compress opens the compression settings. The chat file is never cut: summaries are stored in the chat's metadata and can be undone.
