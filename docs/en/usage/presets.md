# Presets and prompts

A preset decides which parameters each request uses, which prompts it carries and in what order. myTavern uses SillyTavern's Chat Completion preset format, so existing preset files can be imported as they are. This page covers choosing and editing presets, using the prompt manager, and how the preset, character card, persona, worldbooks and chat history are finally put together into one request.

## Choosing, saving, importing and exporting

Presets are in the **AI Response Configuration** drawer of the top bar. The **Chat Completion Presets** dropdown at the very top switches presets; after a switch, the open chat uses the new preset at once.

Changes made in the drawer take effect in the current chat immediately and are written back to the preset file automatically a second or two later; there is no need to save by hand. The buttons beside the dropdown are, in order, **Update current preset** (writes to the file now), **Rename current preset**, **Save preset as** and **Restore current preset** (reads the file again, useful after the file was changed elsewhere). The three buttons to the right of the title are **Import preset**, **Export preset** and **Delete the preset**.

Import accepts `.json` or `.settings` files. The preset name is taken from the file name, and if a preset of that name exists you are asked whether to overwrite it. Export gives a `.json` file of the same name that can be used directly in SillyTavern.

## Generation parameters

The upper part of the drawer holds the sampling and generation parameters. Some parameters only mean something for certain APIs, so myTavern shows them according to the API type of the current connection. For the connection's own settings, see [API connections](/en/usage/connections).

| Parameter | Range | Notes |
|---|---|---|
| Context Size (tokens) | 512–131072; up to 2000000 with **Unlocked Context Size** checked | The total budget of one request; the prompt plus the part reserved for the reply cannot exceed it |
| Max Response Length (tokens) | 1 and up | The upper limit of the reply's length, also reserved out of the context budget |
| Streaming | On / off | Shows the reply as it is generated |
| Temperature | 0–2 | Shown for all connections |
| Frequency Penalty, Presence Penalty | -2–2 | Not shown for Claude, Google AI Studio and Z.AI connections |
| Top K | 0–500 | Shown only for Claude, OpenRouter and Google AI Studio connections |
| Top P | 0–1 | Shown for all connections |
| Repetition Penalty, Min P, Top A | 1–2, 0–1, 0–1 | Shown only for OpenRouter connections |
| Seed | -1 means random | Shown for OpenAI, Custom, OpenRouter, Google AI Studio and xAI connections |
| Reasoning Effort | Auto, Minimum, Low, Medium, High, Maximum | **Auto** means no effort level is given. Not shown for Moonshot, SiliconFlow and Z.AI connections |
| Verbosity | Auto, Low, Medium, High | Limits how detailed the reply is; shown for OpenAI, Custom, OpenRouter and Claude connections |
| Prompt cache lifetime | Default, or the longer lifetimes the connection supports | See [Prompt caching](/en/extensions/prompt-caching) |

Below the parameters is a group of switches saved with the preset, for example **Character Names Behavior**, **Continue prefill**, **Squash system messages**, **Enable function calling**, **Send inline media**, **Request model reasoning** and **Assistant Prefill**. **Utility Prompts** holds several texts with fixed purposes: the impersonation prompt, the World Info format template, the separators for a new chat and a new example chat, the continue nudge and so on.

## The prompt manager

The **Prompts** list at the bottom of the drawer is the prompt manager. The order of the list from top to bottom is the order of these prompts in the request, and the header shows the total tokens of the enabled entries.

The list has two kinds of entries. One is ordinary prompts, whose content is written in the preset. The other is placeholder entries, whose content comes from elsewhere: the character description, character personality, scenario, persona description, World Info (before and after the character definitions), dialogue examples and chat history. The content of a placeholder entry is not edited here; what you can adjust is its position and its switch.

Each row supports these actions:

- Drag the handle on the left to reorder, or select the row and use **Move up** and **Move down** in the toolbar. Ctrl- or Shift-click selects several rows, which then move together.
- Click the switch to enable or disable. A disabled entry stays in the list but does not go into the request.
- Click the pencil icon to edit; double-clicking the row or pressing Enter does the same.
- Click **Remove** to take the entry out of the list. It is still saved in the preset and appears in **Unused prompts** above, from where **Insert prompt** puts it back.
- Prompts you created yourself can be deleted for good with **Delete prompt**.

The toolbar also has **New prompt**, **Duplicate**, **Import a prompt list**, **Export this prompt list** and **Reset current character**. The last one restores the default order; no prompts are lost. New, duplicated and inserted entries land below the row selected last.

The fields of the editing window are as follows.

| Field | Notes |
|---|---|
| Name | The entry's name, for display only |
| Role | Whether the message is sent as System, User or AI Assistant |
| Triggers | Sent only for the selected generation types: Normal, Continue, Impersonate, Swipe, Regenerate, Quiet. Empty means all |
| Position | **Relative** places it outside the chat history in list order; **In-chat** inserts it into the chat history |
| Depth | With **In-chat**, counted in messages: 0 is after the last message, 1 is before the last one. The default is 4 |
| Order | With **In-chat**, at the same depth a lower value goes above and a higher value below. The default is 100 |
| Lifespan | With **In-chat**, **Single turn** or **Persistent**; see the next section |
| Prompt | The entry's content; macros can be used |
| Forbid Overrides | Shown only on the main prompt and the post-history instructions. When checked, the same kind of prompt carried by a character card does not replace it |

## In-chat prompts

A prompt whose position is **In-chat** is not placed before or after the chat history but inserted into it at a given depth. Depth counts messages; one model reply together with the tool calls inside it counts as one.

myTavern works out such prompts only once per turn (from one user input to the next): they are evaluated and positioned at the first request, and the result is saved with that user message. Tool calls, continues, regenerations and swipes in the same turn all reuse this snapshot; its content and position do not change, and the position does not move back as new messages arrive.

**Lifespan** decides how long the snapshot is kept. **Single turn** is the default: the snapshot is kept until the next user input, and the new turn works it out again and places it at a new position. With **Persistent**, a new copy is added every turn, and the snapshots of all past turns stay at their own places in the chat history.

At the same depth there may be both preset prompts and World Info entries. Each is a separate message, and they are compared directly by their own order values: lower values above, higher below; with equal order values they are arranged by role as AI Assistant, User, System. The author's note, the character's note, a persona description placed at a depth and content injected by extensions carry no order value and are all treated as 100; those at the same depth with the same role are merged into one message.

## How the prompt is assembled

When a message is sent, myTavern prepares the content in the order below, and macros are evaluated in this order too, so a variable set with `{{setvar}}` earlier can be read later.

1. Read the character card fields: description, personality and scenario, plus the persona's description.
2. Scan the worldbooks to get the entries activated this time. See [World Info](/en/usage/world-info).
3. Process the preset entries in the prompt manager's order. Placeholder entries are filled with their content; the personality, scenario and World Info first go through the format templates in **Utility Prompts**. If the character card carries its own main prompt or post-history instructions, they replace the preset entries of the same name, unless that entry has **Forbid Overrides** checked; the card's text can use `{{original}}` to refer to the preset's original content.
4. Process the chat history, from the newest message backwards. Hidden messages are not sent, and regex scripts that apply only to the prompt take effect at this step.

Then the layout is fitted to the budget. The available budget is the context size minus the max response length, and, when the request carries tools, minus the tokens of their definitions. The preset entries and the content that must be sent take their space first, and the chat history is filled in from the newest message backwards until nothing more fits; the newest message, the latest user input and this turn's snapshots are always sent. Dialogue examples get budget after the chat history and are sent only if they fit. The **New Chat** separator is added before the chat history, and the **New Example Chat** separator before each group of dialogue examples. If the preset plus the content that must be sent already exceeds the budget, generation reports an error and stops. With context compression on, a request that does not fit is compressed first and then sent; see [Context Manager](/en/extensions/context-manager).

After the layout there are three more steps:

- With **Squash system messages** checked, adjacent system messages are merged into one. In-chat prompts, World Info entries attached in the chat history and the turns of example dialogues stay separate, and merging never crosses a cache breakpoint.
- Extensions can rewrite the messages at this point, for example the Prompt Template extension rendering templates. Messages that render to nothing are dropped.
- The **Prompt Post-Processing** set on the connection runs last. It is set per connection in the **API Connections** drawer, with options to merge consecutive messages of the same role, semi-strict, strict and a single user message. Options not marked "with tools" remove tool calls.

## Macros

Prompts, character card fields and World Info entries can all use macros written in double curly braces, with the same syntax and names as SillyTavern. The most common are `{{user}}` (the persona's name) and `{{char}}` (the character's name); others cover character card fields, recent messages, time and date, randomness and dice, chat variables and global variables. Macros can be nested, for example `{{setvar::a::{{getvar::b}}}}`. Unknown macros are left as they are, for later extensions to handle.

Extensions can register their own macros, which then work everywhere macros are supported. Typing `{{` in the chat input box and continuing to type pops up a completion list of the built-in macros and those registered by extensions; in other text boxes, Ctrl+Space brings it up as well.

## Seeing the prompt that was actually sent

There are three places to see the actual content of a request.

The message buttons of each reply include a **Prompt** button, shown only on replies that were generated. It opens the breakdown of the prompt for that generation: the tokens taken by each part, plus **Show Raw Prompt**, **Copy Prompt** and **Show Prompt Differences** (compared with the previous request).

In the prompt manager, each row's token count comes from the most recently sent request. Clicking an entry's name shows the messages that entry actually produced in the most recent request, which is especially useful for placeholder entries, for example to see which messages the chat history actually sent.

The **Context usage** window of the Context Manager extension shows the token distribution of the next request by category; see [Context Manager](/en/extensions/context-manager).
