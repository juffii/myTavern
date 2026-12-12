---
strategy:
  type: selective
---
Purpose: what goes on when the page closes during a reply: the step's answer the server receives, tool calls waiting for a page, taking a reply up again, stopping, other pages that cannot save the chat meanwhile, what is covered

The page generates a reply: it assembles the prompt, sends the request to the model through the server, shows the answer as it arrives, runs the tool calls and saves the chat. The server receives the model's answer. When the page closes, the phone locks or the connection drops while a reply is being written, the server receives the rest of that answer, keeps it in the data folder's generations/ (it survives a restart of the server), and the next page that opens the chat carries the reply on from where it got to. The result is the same as if the page had stayed open.

## What goes on and what waits

A reply can take several steps, one request to the model each: text and tool calls, then the tool results back to the model, and so on. Only the request under way when the page closed goes on. When that step ends in tool calls, the tools do not run with no page open, and the reply goes no further; the answer waits until a page opens the chat.

## Taking a reply up

A page that opens the chat and finds an answer waiting carries the generation on from its step: the server's copy of the answer is replayed as the stream of that step, with no new request to the model for it, and everything after runs as usual in that page: regexes, reasoning, the events extensions and card scripts listen to (STREAM_TOKEN_RECEIVED, MESSAGE_RECEIVED and the rest, GENERATION_STARTED and GENERATION_ENDED around it), tool calls, the following steps' requests, the saves. The chat shows the normal generating state and Stop works.

The reply is written into the chat file only when a page comes back, because what the reply finally is depends on the page's regexes, scripts and tools; the server never writes the chat itself. Once the reply is in the chat file, the server's copy is deleted. When the chat was changed since the page closed (the reply being written was edited or deleted in another page), the waiting answer no longer fits and is dropped.

## Stopping

Stop makes the server abort its request to the model; what arrived stays in the chat. Closing or reloading the page, or losing the network, does not stop it. Switching to another chat in the same page stops the generation under way.

## Other pages

While a reply is being written by one page, or waits for a page to come back, other pages cannot save that chat: a page that tries is told another page is writing a reply in the chat, and reads the chat again once the reply is done, without the changes it could not save. When the reply's page has closed, the page that reads the chat again takes the reply up and finishes it. Otherwise the last save of a chat wins.

## What is covered

| Case | After the page closes |
|---|---|
| chat replies: sending, regenerating, a swipe that generates, continuing | the current step's answer is received; the reply carries on when a page comes back |
| replies in group chats | the same; the characters after it in that round do not reply |
| tool calls in a reply | run only once a page has the chat open |
| quiet generations, impersonation, context compression, cache renewal, expressions, vector summaries, subagents, requests extensions and scripts send themselves | aborted with the page |
| temporary chats | aborted with the page (no chat file) |
| the server restarts while receiving | what arrived is kept; the page shows it and reports the reply was cut off |
| an answer no page takes up | deleted after 7 days |
