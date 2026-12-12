# Background generation

myTavern generates replies in the browser page: the page assembles the prompt, sends the request to the model through the server, shows the answer as it arrives, runs the tool calls and saves the chat. The model's answer itself is received by the server. When you close the page, lock the phone or lose the connection while a reply is being written, the server goes on receiving that part of the answer to the end, and the next page that opens the chat carries the reply on from where it has got to, with the same result as if the page had stayed open. This page explains what goes on after a page closes, what waits for a page to come back, and what happens when several pages have the same chat open.

## After the page closes

A reply can take several steps: the model writes some text and calls a tool, the tool's result goes back to the model, and the model writes on. Each step is one request to the model. The request under way when the page closes is received to the end by the server, which keeps what it receives in the `generations` folder of the data folder, so a restart of the server does not lose it.

Once that step's answer is complete, it waits until a page opens the chat. Only the part of the answer being written when the page closed goes on: when the step ends in a tool call, the tool does not run while no page is open, and the reply goes no further.

## When a page comes back

A page that opens the chat and finds an answer waiting there carries the generation on from that step. It first shows what the server received, exactly as it came, without sending that request to the model again; from there everything runs as if the page had stayed open: regexes, the handling of reasoning, and the events extensions and character card scripts listen to all happen as usual, tool calls run in this page, and the steps after it ask the model as usual. The chat shows the normal generating state, and **Stop** works as always.

The reply is written into the chat file when a page comes back. What the server receives is only the model's answer: what the reply finally looks like depends on the regexes, scripts and tools in the page, so the server never writes the chat file itself. Once the reply is in the chat file, the server's copy of the answer is deleted.

If the chat was changed after the page closed, for example the reply being written was deleted or edited in another page, the waiting answer no longer fits the chat. The page that opens the chat then drops it and does nothing else.

## Stopping

**Stop** makes the server abort its request to the model; what has arrived stays in the chat as usual. Closing the page, reloading it or losing the network does not count as stopping, and the answer goes on arriving. Switching to another chat in the same page stops the generation under way.

## Several pages at once

While a reply is being written by one page, or is complete and waiting for a page to come back, other pages may not save that chat, as they would overwrite the place the reply goes to. Another page that tries to save it then shows a notice that another page is writing a reply in this chat; once that reply is done, the page reads the chat again, and changes it could not save are not kept. When the reply's page has closed, the page that reads the chat again takes the reply up and finishes it. Apart from this, when several pages save the same chat, the last save wins.

## What it covers

| Case | After the page closes |
|---|---|
| Chat replies: sending, regenerating, swiping right for a new reply, continuing | The current step's answer is received by the server, and generation carries on when a page comes back |
| Replies in group chats | As above; the characters after it in that round do not reply |
| Tool calls in a reply | Run only once a page has the chat open |
| Quiet generations, impersonation, context compression, cache renewal, expression classification, vector summaries, Lyra's subagents | Aborted with the page |
| Requests extensions and scripts send directly | Aborted with the page |
| Temporary chats | No chat file: aborted with the page |
| The server restarts while receiving | What arrived is kept; the page that comes back shows it up to there and reports that the reply was cut off |
| An answer no page takes up | Deleted after 7 days |
