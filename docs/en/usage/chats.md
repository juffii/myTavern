# Chats

This page covers what you do in the chat view: sending and generating, swipes, editing and deleting messages, branches and checkpoints, managing chat files, temporary chats and group chats, as well as how tool calls appear inside messages and the format of chat files.

## Sending and generating

Write a message in the input box and click the send button or press Enter; Shift + Enter starts a new line. Whether Enter sends is decided by **Send on Enter** in the user settings: by default it sends on a computer and starts a new line on a touch device; set to **Disabled**, Ctrl + Enter sends instead. Input that starts with `/` is run as a slash command and is not sent as a message.

The wand menu to the left of the input box has **Embed file or image**, which attaches an image or text file to the message you are about to send; pasting an image into the input box works too.

While a reply is generated the **Abort request** button appears; click it to stop, and what was generated so far stays in the message. A message you send during generation waits above the input box, and the model reads it before its next step; if the reply ends first, the queued messages are sent right after it.

The three-line button to the left of the input box opens the options menu. Three of its items concern generation:

| Item | Effect |
|---|---|
| Regenerate | Discards the last reply and generates it again |
| Impersonate | Has the model write a message as you; the result goes into the input box and is not sent |
| Continue | Has the model carry on from the last message |

With **Quick 'Continue' button** and **Quick 'Impersonate' button** checked in the user settings, these two buttons stay to the right of the input box.

Replies are generated in the browser page, and the server receives the model's answer: when the page is closed, the server still receives the rest of the reply being written, and the chat shows it when it is opened again; see [Background generation](/en/agent/background-generation).

## Swipes

The last reply has a left and a right arrow beside it. On the last swipe, the right arrow generates a new alternative reply and keeps the earlier ones; after that the arrows switch between the swipes, and a counter by the arrow shows which one is shown out of how many. On a touch device, swiping the last message left or right does the same; **Gestures** in the user settings turns this off.

The first message of a new chat is the character's first message. If the character has alternate greetings, they are swipes of that first message and are switched with the same arrows, but the right arrow on the last greeting does not generate anything new.

If a reply that is being replaced or discarded contains tool calls that changed character cards, worldbooks, presets or chat variables, myTavern asks whether to undo those changes before regenerating, generating a new swipe, deleting or branching. See [Undoing tool changes](/en/agent/undo).

## Editing and deleting messages

Every message has a pencil button, **Edit**, at its top right. It turns the message into an editable text box; press Ctrl + Enter or click **Confirm** to save, and press Esc or click **Cancel** to discard. With **Click to Edit** checked in the user settings, clicking the message text starts editing directly.

While editing there is a further row of buttons:

| Button | Effect |
|---|---|
| Copy this message | Inserts an identical message below |
| Add a reasoning block | Gives the message editable reasoning text |
| Delete this message | Deletes the message; when it has several swipes you can choose **Delete only this swipe** |
| Move message up / Move message down | Changes the order of messages |

The **Message Actions** button next to the pencil reveals more actions: **Exclude message from prompts** keeps a message in the chat without sending it to the model, marks it with a ghost icon, and is reversed with **Include message in prompts**; **Embed file or image** adds an attachment to an existing message; **Copy** puts the message text on the clipboard; and there are **Create checkpoint** and **Create branch**.

To delete several messages at once, choose **Delete messages** in the options menu and click a message: it and every message after it are selected. Click **Delete** to confirm or **Cancel** to leave.

Reasoning returned by the model is shown in a collapsible block above the message text and can be edited, copied or removed on its own. Every later request sends each reply's reasoning back to the model that wrote it, in the form its API takes: most APIs take the text; Claude, models through OpenRouter and Gemini take only the reasoning they signed; the Chat Completions of OpenAI and xAI take none. After switching models, the reasoning an earlier model wrote is no longer sent.

## Branches and checkpoints

A branch and a checkpoint both save the chat from its start up to a given message as a new chat file; they differ in where you go next.

**Create branch** saves the copy and opens it at once; its file name is the original chat's name followed by `- Branch #N`. You continue in the branch and the original chat is unaffected.

**Create checkpoint** first asks for a name, saves the copy and stays in the original chat, leaving a flag icon, **Open checkpoint chat**, on that message; click it to enter the checkpoint. **Save checkpoint** in the options menu does the same for the last message.

Branches and checkpoints remember where they came from: the options menu inside them shows **Back to parent chat**. Renaming a chat file breaks these links. Temporary chats support neither branches nor checkpoints.

## Managing chat files

The options menu items about chat files:

| Item | Effect |
|---|---|
| Start new chat | Creates a new chat for the current character and opens it |
| Manage chat files | Opens the current character's list of chats |
| Close chat | Closes the current chat and returns to the welcome screen |

The **Manage chat files** window lists all of the character's chats by last modification, each with its file name, message count, time, size and the start of its last message. Click one to switch to it. The buttons on the right rename, export and delete; the export button gives a JSONL file on a left click and a TXT file with only the conversation text on a right click. At the top of the window you can search by file name or last message and create a chat with **New Chat**. **New chat in folder…** creates a chat whose tools work in a folder you choose; see [Files and commands](/en/agent/files-and-commands).

**Import Chat** at the top of the window imports chat files as new chats of the character; several can be selected at once. It takes SillyTavern's own JSONL chats (Chub's exports included) and the JSON chats of other frontends: KoboldAI Lite, CAI Tools, oobabooga, Agnai and RisuAI. A CAI Tools file becomes one chat per conversation in it. Imported chats are named `Character name - timestamp imported.jsonl`, and in other frontends' chats your messages carry the current persona's name. A group chat imports only SillyTavern's JSONL chats.

When no chat is open, **Recent Chats** on the welcome screen lists the latest chats of all characters; you can open one directly, or pin, rename or delete it there. **Auto-load Last Chat** in the user settings is checked by default, so opening the page returns to the chat you were last in.

A character's chats are stored under `data/default-user/chats`, in a folder named after the card's file name. The old file is backed up before each save, and a deleted chat is backed up first as well; see [Data and backups](/en/admin/data-and-backups).

## Author's note

**Author's Note** in the options menu opens the current chat's author's note. It is a piece of text inserted into the prompt at a fixed position and frequency, suited to narrative style or plot reminders.

| Setting | Meaning |
|---|---|
| Insertion frequency | Counted in user messages: inserted every so many; 1 means every time, 0 disables it; the default is 1 |
| Position | **After the main prompt**, **In chat @ depth** or **Before the main prompt**; the default is **In chat @ depth** |
| Depth | With **In chat @ depth**, how many messages from the end of the chat; the default is 4 |
| Role | Inserted as System, User or AI; the default is System |

Click **Save this chat's note** when done. **Default author's note (new chats)** at the bottom of the window sets the note new chats start with; existing chats are not affected.

## Temporary chats

A temporary chat needs no character: you talk to a blank character named Assistant, with the current preset, persona and connection. It is not saved to a file, and its contents are cleared when you leave or reload the page.

There are four ways to start one: click **Temporary Chat** on the welcome screen; choose **Temporary Chat** in the options menu; enter the command `/tempchat`; or simply send a message from the input box while no chat is open.

During a temporary chat a status bar sits above the input box. Its **Export / import** button exports the current contents as a JSONL or TXT file, or imports a JSONL chat file to carry on from.

## Group chats

A group chat lets several characters speak in one chat. Click **Create New Group** above the character list and enter a group name; the group is created and opened, and the **Character Management** panel shows its settings. Choose characters in the **Add Members** dropdown to add them. A group has no members when it is created, so its first chat is empty; when you later use **Start new chat** in the group, every enabled member posts its own first message.

**Group reply strategy** decides who replies after you send a message:

| Option | Behaviour |
|---|---|
| Natural order | Members whose names are mentioned in the message reply; in addition, each member decides at random, by its **Talkativeness**, whether to reply; if nobody is picked, one is chosen at random |
| List order | Every enabled member replies in list order |
| Manual | Nobody replies automatically after a message; you pick who speaks with the button beside a member; sending an empty message has a random member reply |
| Pooled order | Each time, one member is picked at random from those who have not spoken yet in this round |

In natural order, when you trigger a reply by sending an empty message, the member who spoke last does not speak again by default; **Allow Self Responses** removes that restriction.

**Group generation handling mode** decides whose card goes into the prompt. **Swap character cards** uses only the card of the member who is speaking; the two **Join character cards** options join the members' descriptions, personalities, scenarios, example dialogues and similar fields, and differ in whether disabled members are included. **Join Prefix** and **Join Suffix** can wrap each member's text when joining.

In the **Current Members** list each member has a row of buttons: the switch disables or enables the member, and a disabled member takes no part in automatic replies; the speech bubble has that member reply right away; the up and down arrows reorder; the cross removes the member from the group.

A group chat uses the options menu to start new chats and manage chat files in the same way. Deleting a group deletes its chat files too.

## Tool calls in messages

When the model calls tools during a reply, the process is shown inside the message: which tool was called, with what arguments, what it returned, and whether a call failed, was cancelled or was denied. The style is chosen under **Message rendering** in the **Agent** panel of the top bar:

| Style | What is shown |
|---|---|
| Timeline | A timeline down the left with one dot per thought and per call, each with its input and output |
| Collapsed | One summary line per step that opens into the list of calls, each of which opens to its input and output; this is the default |
| SillyTavern style | A header bar like the reasoning block that opens into the list of calls |
| Hidden | Tool calls are not shown |

For where tools come from and how they are authorised, see the [agent overview](/en/agent/overview).

## Chat file format

Chat files are JSONL, the same as SillyTavern's: the first line is the chat header, with the user name, character name, creation time and chat metadata (the author's note, chat variables and the like live here); every following line is one message, and swipes and tool call records are stored in their own messages. The default file name is `Character name - timestamp.jsonl`. A file of this kind placed in the character's chat folder appears in the **Manage chat files** list.
