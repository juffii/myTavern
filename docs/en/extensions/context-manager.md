# Context Manager

The Context Manager is an extension built into myTavern that does three things: it shows how much of the context the next request takes, records the token usage and cost of every request, and compresses earlier chat history into a summary when the context is nearly full. It also comes with monitoring and renewal tools for the prompt cache, which are covered separately in [Prompt caching](/en/extensions/prompt-caching).

## Where to find it

The wand menu to the left of the input box has four items: **Context usage**, **Usage Stats**, **Context compression** and **Cache tools**, each opening a floating window that can be dragged. They can also be opened with a slash command:

```
/ctx-open usage
```

The argument can be `occupancy`, `usage`, `compress` or `cache`; without one, the context usage window opens.

There is also a status indicator to the left of the input box; clicking it opens **Context usage** as well. It is made of up to three parts: a ring and a percentage when the next request takes more than 50% of the available budget; a clock and the remaining cache time when the connection supports prompt caching and this chat has already sent a request; and a spinning icon while a summary is being generated. If you do not want to see it, turn off **Show status left of the input box** under **Context Manager** in the **Extensions** drawer.

## Context usage

The **Context usage** window shows what the current chat's next request is made of. At the top are the model name and the total, for example what percentage of the context size is used; below are a segmented bar and a table listing the tokens and share of each category.

![The Context usage window: the model, the total, and the share of system and preset, character, lorebook, chat history, tools, reserved reply and free space](/screenshots/en/context.png)

| Category | What it contains |
|---|---|
| System and preset | The prompts in the preset and the various fixed control texts |
| Character | The character card's description, personality and scenario, plus the persona's description |
| Lorebook | The World Info entries activated this time |
| Example dialogue | The character card's dialogue examples |
| Injections and notes | The author's note, the character's note and content injected by extensions |
| Compression summary | The summary standing in for earlier messages |
| Chat History | The chat messages actually sent |
| Tools | The tool definitions given to the model, plus the tool calls and their results in the chat history |
| Reserved for the reply | The max response length in the preset |
| Free space | The context size minus all of the above |

These numbers come from a dry-run assembly that is not sent: myTavern puts the whole next request together from the current chat, preset and worldbooks and then counts it, with compression summaries already taken into account. While a reply is being generated, the window shows the request most recently sent in that step.

### Token counting

Tokens are counted locally with the same tokenizers as SillyTavern. By default the closest tokenizer is chosen automatically from the model name; you can also set one with **Tokenizer** in the Advanced Formatting drawer of the top bar (the letter A icon). Some tokenizers are downloaded only when first used.

For many models a local tokenizer is only an approximation. So after each request returns, myTavern records the actual input token count reported by the provider and uses it as the baseline next time, estimating only what was added since. The total in the window is therefore closer to the figure on the bill than a purely local count. Long chats are counted in the background: an estimate is shown first and updated automatically when the count finishes.

## Usage Stats

Every model request sent through myTavern is recorded in the usage ledger, whether it comes from a chat, a script, an extension, or compression and cache renewal. Each record holds the time, the source, the connection, the requested model and the model that actually answered, the character and chat it belongs to, the input and output tokens, the reasoning tokens among them, the cache read and cache write tokens, the wait for the first token, the total duration, and the status: success, failure or aborted. Records contain no message content. The ledger is stored by month in the `usage` folder of the data directory; for backups see [Data and backups](/en/admin/data-and-backups).

The **Usage Stats** window has three tabs.

**Overview** shows the total cost, request count, token usage, cache hit rate and average unit price for the chosen time range, compared with the previous period of the same length. Below are rankings by character, source and connection, and charts of cost or token trends by model, token composition, cache reads and writes, and cache hit rate. At the top right you can filter by connection, model, source and character, change the time range (the last 30 days by default), and export the current range as CSV or JSON.

**Logs** lists requests one by one, with search and a status filter. Opening one shows its full details, including which model's prices it was charged at.

Under **Settings**, **Data** lets you set **Keep records (days)**, where 0 means keep forever, and has **Clear all records**.

### Pricing

Costs are estimated by multiplying token counts by the model's unit prices. The prices are kept in `model-pricing.json` in the data directory; the **Pricing** page under **Settings** is the editor for this file, and you can also edit the file directly and click **Reload file**.

Prices are in US dollars per million tokens, in four parts: input, output, cache hit and cache write; the last two are charged at the input price when left empty. myTavern comes with a price table for common models, and there are three ways to add others:

- **Sync now** fetches the latest prices from models.dev. With **Sync models.dev pricing automatically** on, it syncs once at startup and once a day. With the **Common models** switch on, syncing also fills in prices for models used in the last 30 days that have no price yet.
- **Add from catalog** searches the models.dev catalog and lets you tick models.
- **Add manually** lets you fill in prices yourself. The model ID can use the `*` wildcard or `/regex/`. Prices entered by hand are not overwritten by syncing.

Models are matched case-insensitively, ignoring provider prefixes, date suffixes and the difference between dots and dashes. Requests with no price found are not counted in the cost, and **Overview** notes how many requests had no pricing.

**Billing defaults** sets two things per connection: **Default multiplier** is for relay services that charge the official price times a factor; **Billing mode** decides whether cost is computed from the **Returned model** (the default), the **Requested model** or what is **Reported by the provider**; the last uses the amount the provider returns with the response, which OpenRouter currently provides. **Display currency** sets the currency symbol and its exchange rate to the US dollar; the prices themselves are always entered in US dollars.

## Context compression

Once a chat grows long, earlier messages can be replaced by a summary. Compression is on and automatic by default and works in two steps, so that requests both before and after compression can hit the prompt cache.

The first step is making the summary. When the next request reaches the first threshold (60% of the context size by default), myTavern asks the model for a summary right after the reply ends. This request is the very next request the chat would have sent, with only a summarising instruction added at the end, so it can read the cache just written and costs little. Once written, the summary is held back; the chat carries on as before, and the requests do not change.

The second step is the replacement. When the content added after the summary reaches the second threshold (20% of the context size by default), the summary takes the place of the messages it covers. From then on, the request holds the summary plus the original text after it.

There are two cases in which the replacement comes early. When a single reply calls many tools in a row and reaches the first threshold midway, myTavern makes the summary between two tool steps and replaces at once, and then the reply continues. When a request cannot fit into the context at all, the existing summary is applied before sending, and if needed compression is done on the spot; when automatic compression is off or there is too little to compress, the earliest messages are left out and a notice pops up.

Compression never deletes messages. The summary is stored in the chat file's metadata; in the chat window, replaced messages are faded, the boundary of the replacement is drawn as a dashed line, and the boundary of a summary waiting to replace is drawn as a dotted line. If a message covered by a summary is edited, swiped or deleted after the summary was made, the summary is marked outdated and no longer applied.

### Settings

The **Settings** tab of the **Context compression** window has five pages.

| Page | Contents |
|---|---|
| Basic | **Enable context compression** (when off, existing summaries are not used either); **Compress automatically** (when off, summaries can only be made and applied by hand); **Notify when done**; **Mark in chat** |
| API | Where summary requests go. **Same as chat** uses the chat's connection, model and parameters and can read the chat's cache; **Custom** uses a separate API, key and model and does not hit the chat's cache. This page also has the max output tokens (8192 by default), the timeout and the number of retries |
| Timing | The two thresholds. The unit can be a percentage of the context, tokens, or a number of replies |
| Prompts | Which messages make up the summary request, the summarising instruction, fixed extra instructions, the target length, and where the summary goes after replacement and with what template it is wrapped |
| Other | Tool result clearing |

The contents of the **Timing**, **Prompts** and **Other** pages belong to the compression preset, which is switched at the bottom left of the settings. There are three built-in presets: **Story** (the default) suits playing a chat as a novel, **Chat** suits talking with a single character, and **Agent session** suits chats that get work done with tools. After changing a built-in preset you can save it as your own preset.

By default the summary is placed at the start of the chat history, in place of the replaced messages. It can also go before or after the main prompt, or not be placed automatically and only be referenced in the preset with the `{{context_summary}}` macro.

**Tool result clearing** is another way to save context that needs no model call: only the full results of the last few tool records are kept, and larger earlier results are replaced by a one-line placeholder. Clearing happens in batches, so the start of the request does not change with every tool call and the cache still hits. It is on by default in the **Agent session** preset. For agents and tools, see the [agent overview](/en/agent/overview).

### Viewing, compressing by hand and undoing

The **This chat** tab of the **Context compression** window shows the current chat's compression state: accumulating, summary ready and waiting to replace, or being generated, and how far it is from the two thresholds. The chart below divides the chat history into three parts, replaced, summarised and not yet summarised, and gives the size actually sent and the tokens saved.

Existing summaries are listed as cards. A summary in effect can be expanded to view, edited, copied, or undone with **Undo**: after undoing, the previous summary takes over, or if there is none, the full chat history is sent again. A summary waiting to replace can be applied with **Replace now** or dropped with **Discard**.

**Compress manually** makes a summary at any time, and you can fill in what to keep in particular this time. **Summarize** only makes the summary, which still replaces by the thresholds; **Summarize and replace now** does both in one step. The matching slash commands are as follows.

| Command | Effect |
|---|---|
| `/compact focus notes` | Makes a summary and replaces at once. With `apply=false` it only makes the summary |
| `/ctx-apply` | Applies the summary waiting to replace |
| `/ctx-undo` | Undoes the summary in effect |
| `/ctx-summary` | Returns the text of the current summary |
| `/ctx-stats` | Returns the current usage, compression progress and cache prediction, as JSON |

At the bottom of the window, **Turn off compression for this chat** turns compression off for the current chat only, and **Clear all summaries of this chat** deletes all of this chat's summaries, after which the full chat history is sent again.
