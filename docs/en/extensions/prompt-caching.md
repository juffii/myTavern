# Prompt caching

Many model services cache the part at the start of a request that is the same as in the most recent request, and charge less for it when it is read again, with faster responses too. Every roleplay request carries the same preset, character card and a long chat history, so whether the cache hits makes a large difference to cost. This page covers which connections myTavern uses caching on, the settings involved, how the start of the request is kept unchanged, and how to see the hits. The windows involved belong to the [Context Manager](/en/extensions/context-manager) extension.

## Cache modes and the connections they apply to

myTavern recognises which service a connection belongs to from its API address, API type and model name, then looks up that service's cache mode in a built-in rule table. There are four cache modes.

| Mode | Meaning |
|---|---|
| Automatic prefix | The provider caches the start of the request automatically; nothing needs to be marked in the request. Most rules for OpenAI, DeepSeek, Google AI Studio, Kimi, Grok, GLM, Qwen, MiniMax, Groq and Mistral are of this kind; some of their models also support explicit breakpoints, as the rule table shows |
| Explicit breakpoints | The request has to mark where caching ends. Claude is of this kind, whether reached directly through Anthropic or via OpenRouter |
| No caching | The connection has no server-side cache |
| Unknown | The service cannot be recognised, or no rule is registered for this model. myTavern then does not guess and sends no cache parameters |

Each rule also records the minimum cacheable length, the cache lifetime, whether a read refreshes the lifetime, and the maximum number of explicit breakpoints. For the values of each model, the rule table in the interface is authoritative: open **Cache tools** from the wand menu and search and view them under **Built-in rules** on the **Cache rules** page.

Models reached through a relay often cannot be recognised. On the **Cache rules** page you can create a rule under **My rules** that matches by API address and model name and sets the cache mode, lifetime and other parameters; or click **Override** on a built-in rule to replace only its parameters.

## Settings

Caching does not need to be turned on; once a connection is recognised, it works according to its rule. There are three places to adjust.

**Prompt cache lifetime** in the preset is in the **AI Response Configuration** drawer. The default uses the provider's default lifetime; when the connection supports a longer cache you can choose **1 hour** (Claude directly through Anthropic, Claude via OpenRouter, Kimi K3) or **24 hours** (supported OpenAI models). Claude's 1-hour cache write price is 2 times the input price. When the connection does not support it, the option is greyed out, with the recognised service and the reason written below it.

The lower part of the **Cache monitor** page in **Cache tools** lists every API connection: what service it was recognised as, which cache mode it uses and how long the lifetime is. Expanding a row shows how it was recognised and the details of the rule. When the provider supports both modes, a **Cache mode** option appears here, with **Provider default**, **Automatic prefix** or **Explicit breakpoints**.

For a connection whose lifetime cannot be set by the request and has no value in the built-in rules, you can choose **Enter manually** on the same row and enter a duration. It is used only for the countdown and the hit prediction and does not change how the provider behaves.

## Where the breakpoints go

For connections with explicit breakpoints, myTavern marks breakpoints at the end of several stable prefixes in the request: the end of the preset part before the chat history, the latest user input, the World Info entries and in-chat prompts attached after that input, the end of the chat history, and the end of the whole request. Providers allow a limited number of breakpoints (4 for Claude); beyond that, the breakpoints of the system prompt part and the last few are kept first.

With this arrangement, the next turn's request can read from the cache everything up to the previous turn's user input, while regenerations, swipes and tool steps in the same turn can read up to the later breakpoints. With the 1-hour cache chosen, the breakpoints that only serve the current turn still use the 5-minute lifetime, so as not to pay the higher write price for content that will soon be of no use.

Connections with automatic prefixes need no breakpoints. Requests to OpenAI, Azure OpenAI and Mistral carry a cache key computed from the stable prefix, and requests to xAI carry a conversation ID, so that the requests of one chat land on the same cache.

## Keeping the prefix stable

A cache only recognises a start that is exactly the same; any change earlier on invalidates everything after it. myTavern's prompt assembly does several things with this in mind.

- World Info entries triggered by keywords are attached after the user message that triggered them, instead of being inserted back at the World Info position at the start of the prompt. Which entries a turn triggered does not change the preset and character definition part.
- Keyword activation is decided only once per turn; tool steps, regenerations and swipes in the same turn reuse the result. An entry's text stays as it was when first sent, and the macros in it are not evaluated again.
- In-chat prompts and World Info entries placed at a depth are worked out only once per turn, and their position is fixed beside the message of that time; they do not slide with new messages.
- Context compression works in two steps: the summary request follows the chat request so that it reads the cache, and the replacement happens only once, after enough content has built up. Tool result clearing is done in batches.
- Neither squashing system messages nor prompt post-processing merges messages across a breakpoint.

For the details of these mechanisms, see [Presets and prompts](/en/usage/presets) and [World Info](/en/usage/world-info).

## What causes misses

- Changing the connection or model. Different connections, models and different extra parameters on a connection each have their own cache, not shared with one another.
- The lifetime has run out. Most caches expire after a few minutes without requests.
- Earlier content changed: a preset entry or an earlier message was edited, the character or persona was switched, a time or random macro was used early in the preset, or the tool list is different.
- The request is too short to reach the rule's minimum cacheable length.
- Each compression replacement and each batch of tool result clearing invalidates the cache once, after which it is built again.
- When the chat history exceeds the budget and the earliest messages are left out, the start of the chat history part changes.

## Hit prediction and the cache monitor

The clock to the left of the input box shows how long the current chat's cache has left. Hovering over it shows the predicted hit ratio and token count. The prediction works like this: the next request is assembled as a dry run and compared message by message with the request this chat actually sent last, to find how long the shared start is; for connections with explicit breakpoints, it counts only up to the last breakpoint within the shared part.

When the clock turns to a warning colour, the tooltip states the reason: the API changed (the previous request used another connection or model), the cache has expired, or the context changed, and it points out from which piece of content things differ. The record of the previous request is stored in the browser, so only requests sent from this browser can be predicted.

The **Cache monitor** page in **Cache tools** lists the cache state of each chat's most recent request: whether it is still valid, the remaining time, the hit rate reported by the provider, and the read and write tokens. Expanding a row shows the rule that applies, where the lifetime came from and the time of the last read. Long-term hit rates and the cost saved by caching are in **Usage Stats**.

## Auto renewal

The **Auto renewal** page in **Cache tools** can keep some chats' caches valid: when a cache is about to expire, the chat's previous request is sent again unchanged, asking for only a very short output, and charged at the cache read price. It is off by default.

After turning on **Cache renewal**, add chats to the renewal list, or turn on **Add automatically** so that chats that have sent requests are added on their own. The settings you can adjust are the list's **Maximum entries** (3 by default), each item's **Default retention** (30 minutes by default, after which it is removed from the list automatically), the **Renew ahead** time (60 seconds by default), and how you are notified. **Require the provider to report caching** is on by default: requests for which the provider has never reported cache reads or writes are not renewed, because if there is actually no cache, resending is charged at the full price.

When a renewal fails or the cache is found to be lost, renewal stops automatically and resumes after this chat's next normal request. Caches whose lifetime is not refreshed by a read cannot be renewed. Renewal is carried out by an open myTavern page and does not continue once the page is closed.

## Maintaining the cache rules

The built-in rules were compiled from each provider's official documentation, and every rule is marked with the date it was verified and a link to the documentation. Providers' caching policies change, so **Official sources** at the bottom of the **Cache rules** page offers a check: **Check for changes** fetches each official document and compares it with its content at the last check; with **Check daily** on, the server checks automatically once a day.

The check only compares documents and never changes the rules automatically. When a source shows **Changed, needs review**, the matching rule may be out of date: go by the usage the provider actually reports, use **Override** to adjust the parameters if needed, and wait for myTavern to update its built-in rules.
