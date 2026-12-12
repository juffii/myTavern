# The chat as an agent session

myTavern treats every chat as one persistent agent session: while writing a reply the AI can call tools, the calls and their results stay in the chat record, and the AI goes on writing once it has seen the results. This page explains how that works, where tools come from, what the **Agent** panel controls, and which API connections can call tools.

For a complete character card written this way, see [The example card Guixu](/en/agent/example-card).

## The tool loop within one reply

When you send a message, myTavern sends a request to the model and the model starts writing. If it ends that step by calling tools, myTavern runs them, hands the results back and asks again; the model can write more and call more tools, and so on, until it finishes without calling a tool, the limit is reached, or you press stop. All of this is one reply.

Each request to the model is one step, the final answer included. The most steps a reply may take is the **Tool Call Recurse Limit** in the **Agent** panel, 6 by default. At the limit, the last step is sent without tools, so the model can only answer.

Several calls in one step run in the order the model wrote them. A tool can declare that a call only reads and changes nothing; read-only calls in a row run at the same time, the others one after another. The results still go back to the model in the order the calls were written.

You can keep sending messages while a reply is generated. They wait above the message box under **Queued: the AI reads these before its next step**, and the model reads them before its next step; if the reply ends first, they are sent as usual once it has ended.

The stop button next to the message box ends the reply: the text written so far is kept, and calls that have not started are cancelled.

## How tool calls appear in the chat

A reply with tool calls is stored in several pieces: the text the model wrote before calling tools is one message, the calls of that step and their results are a tool call record, and the text that follows goes into the next message. All of them are saved in the chat file, the tool call records in SillyTavern's tool call message format. When you open the chat again they are shown as they were, and in later turns the model can see what it called and what came back.

**Message rendering** in the **Agent** panel decides how tool call records are shown:

| Option | What you see |
|---|---|
| **Timeline** | A timeline on the left with one dot per thought or call, each with its input and output; click to expand all |
| **Collapsed** (default) | One summary line per step, expanding to the list of calls; each call expands to its input and output |
| **SillyTavern style** | A header like the reasoning block, expanding to the list of calls |
| **Hidden** | Tool call messages are not shown |

While a call is under way its record shows **Generating…**, **Waiting to run…** and **Running…** in turn; afterwards, calls that failed, were cancelled or were denied by you are marked as such. Pictures a tool returns are shown with its result.

Some tools are registered as **Stealth**: after such a call the model is not asked to continue, and the result is not shown in the chat.

## Swipes, regenerate and continue

Regenerating replaces the last reply, together with every step of text and every tool call record that belongs to it.

Swiping right on the last reply to generate a new one makes the model go through the tool loop again from the start. The steps and tool call records of the earlier swipe stay in the chat file, but they are no longer shown or sent to the model; they come back when you swipe back to it.

Continue only makes the model carry on with the current reply, and no tools are offered for it. Impersonation and quiet generations in the background are sent without tools as well.

Each piece of a reply is a message of its own and can be deleted on its own like any other message. If the final message of a reply has several swipes, you can choose **Delete only this swipe** when deleting it, which removes just the swipe shown together with the steps and tool call records that belong to it; deleting the whole message also removes what its other swipes left in the chat file.

Tools may already have changed a character card, a worldbook, a preset or the chat's variables. Before regenerating, generating a new swipe, deleting messages or creating a branch, myTavern can put those changes back, see [Undoing tool changes](/en/agent/undo).

## Where tools come from

myTavern has no tools of its own. Tools are registered by code that runs in the page:

- Tavern Helper scripts kept in a character card, in a preset, or in the global script library;
- extensions;
- the STscript command `/tools-register`.

The tools of the built-in character Lyra arrive the same way: a script in Lyra's character card registers them, so they exist only while a chat with Lyra is open, see [Lyra](/en/lyra/overview).

A tool lasts as long as the code that registered it. When you switch to another chat and a card's scripts unload, the tools they registered go too. Every tool is counted to whoever registered it, called its app, and whether a tool has to ask you before it does something is decided per app, see [Permissions](/en/agent/permissions). For writing tools, see [Tools API](/en/dev/tools-api).

## The Agent panel

The wrench button in the top bar opens the **Agent** panel, which holds every setting that concerns tools.

| Item | What it does |
|---|---|
| **Tool calling** | **Native tool calling** (default), **Text protocol (for APIs without tool calling)** or **Off** |
| **App permissions** | What each app has been allowed, see [Permissions](/en/agent/permissions) |
| **Working directory** | The folder of this computer the chat's tools work in, see [Files and commands on this computer](/en/agent/files-and-commands) |
| **Web search** | The search service for tools that search the web: DuckDuckGo (default, no key), SearXNG, Tavily, Serper, SerpApi or Z.AI |
| **Tool Call Recurse Limit** | The most requests to the model per generation, 1 to 200, default 6; check **Unlimited (until the model stops calling tools, or you stop it)** for no limit |
| **Message rendering** | How tool call records are shown, see above |
| **Undo changes made by tools** | Whether tool changes are put back before regenerating, deleting and the like, see [Undoing tool changes](/en/agent/undo) |
| **Available tools** | The tools registered right now |

**Available tools** lists each tool with its name, its app, its description and its parameters. Uncheck a tool and it is no longer offered to the model. The switches apply only to tools registered at the moment: when a tool is unregistered its switch is cleared, and it is enabled again when registered.

## Which connections can call tools

Tools are sent along with chat completion requests and work with every kind of connection, on three conditions.

First, **Tool calling** is not **Off**. **Enable function calling** in **AI Response Configuration** is the same switch, and the Tool Call Recurse Limit there is the same setting as the one in the **Agent** panel.

Second, the connection's **Prompt Post-Processing** is **None** or one of the options "with tools". The other options remove tools from the request, and the **Agent** panel shows a warning when one is selected.

Third, the model itself supports tool calling. If the API rejects a request with native tools, myTavern retries it with the text protocol automatically; you can also select **Text protocol** yourself. The text protocol writes the tool descriptions into the prompt and has the model call a tool by writing a `<tool_call>` block in its text. It does not depend on the API's tool calling, and how well it works depends on the model keeping to the format.

With Google's API, Gemma 3 models are not sent tools, and neither are image models when image output is requested.

## When nothing registers tools

When no script or extension has registered a tool, requests carry no tools and the chat is an ordinary roleplay chat. **Available tools** then reads "No tools are registered. Tools are registered by character card scripts (Tavern Helper), extensions or /tools-register." None of the settings above affect such a chat.
