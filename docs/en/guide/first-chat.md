# Your first chat

This page takes you from a freshly started myTavern to your first reply: a look at the interface, adding an API connection, importing or picking a character card, and sending a message. Each step has its own detailed page; this one only covers the shortest path. If myTavern is not running yet, start with [Installation and updating](/en/guide/installation).

## A tour of the interface

The page has three parts: a row of icons at the top, the chat area in the middle, and the input box at the bottom.

Each icon at the top opens a panel, and a second click closes it. From left to right they are:

| Panel | What is in it |
|---|---|
| **AI Response Configuration** | Presets, sampling parameters and the prompt list; see [Presets](/en/usage/presets) |
| **API Connections** | Which model service to connect to, its key and model; see [API connections](/en/usage/connections) |
| **Advanced Formatting** | Templates, custom stopping strings and other formatting options |
| **Agent** | How tools are offered to the model, what tools may do, and the registered tools; see [Agent overview](/en/agent/overview) |
| **World Info** | Worldbooks and their entries; see [World Info](/en/usage/world-info) |
| **User Settings** | Interface language, theme and chat display options; see [Settings](/en/usage/settings) |
| **Change Background Image** | The chat background |
| **Extensions** | Managing extensions, and the settings of extensions such as Regex and Quick Replies; see [Installing extensions](/en/extensions/installing) |
| **Persona Management** | Your personas |
| **Character Management** | The character list; importing, creating and editing character cards; see [Characters](/en/usage/characters) |
| **Workbench** | The files of the chat's folder, an editor and a preview; see [Files and commands](/en/agent/files-and-commands) |

While no chat is open, the chat area shows the welcome screen: the **Recent Chats** list at the top, where a click on an entry returns to that chat, and below it the assistant's greeting and four buttons, **Temporary Chat**, **API Connections**, **Character Management** and **Extensions**. The last three open the panel of that name.

There are two buttons to the left of the input box. The one with three lines opens the chat menu, with **Start new chat**, the temporary chat, **Close chat**, **Manage chat files**, **Delete messages**, **Regenerate**, **Continue** and more; the magic wand opens the menu items that extensions add. The send button is to the right of the input box, and an **Abort request** button appears next to it while a reply is being generated.

The interface language follows the browser's language, and can be changed under **Language** in the **User Settings** panel.

## Adding an API connection

A fresh install has a single connection, **Mock (offline test)**, which calls no model and replies with a fixed mock text. To get real replies, add a connection:

1. Click the **API Connections** icon at the top.
2. Pick the provider under **Chat Completion Source**. The list has OpenAI, Claude, DeepSeek, Google AI Studio, Moonshot AI, OpenCode Go, OpenRouter, SiliconFlow, xAI (Grok) and Z.AI (GLM); for any other service with an OpenAI-compatible API, proxies and local models included, pick **Custom (OpenAI-compatible)**.
3. With **Custom (OpenAI-compatible)**, enter the service's address under **Custom Endpoint (Base URL)**. It usually ends in `/v1`; `/chat/completions` is added automatically.
4. Paste the API key into the key field.
5. Click **Connect**. When the connection works, the status below changes from **No connection...** to **Valid**, and the model list is fetched.
6. Pick a model.

The picture shows the panel after connecting, here with the mock connection.

![The API Connections panel with the Mock (offline test) connection selected and its status Valid](/screenshots/en/connections.png)

The key is stored on the server; after you click **Connect** the field only shows **Key saved**, never the key itself. To check the whole path, click **Test Message**, which sends the model a very short message; that request is billed like any other. The other options of a connection are described in [API connections](/en/usage/connections).

## Importing or picking a character card

Click the **Character Management** icon at the top to open the character list. The built-in Lyra is already there; if SillyTavern is installed on the computer, its character cards appear here directly as well, see [Using SillyTavern data](/en/guide/sillytavern-data).

To add![The character list open, with the example character Mira and the built-in Lyra](/screenshots/en/characters.png)

 a new character card, click the **Import Character from File** button above the list and choose character card files in PNG or JSON format; several can be chosen at once. When a card has an embedded lorebook, you are asked after the import whether to import it and link it to the character. The **Create New Character** button next to it starts a card from scratch.

A click on a character in the list opens the chat with it: the most recent chat when there is one, otherwise a new chat that shows the card's first message. When a card has embedded regex scripts, the first time you open it you are asked whether to allow them.

## Sending the first message

Type into the input box at the bottom and press Enter or click the send button. The reply appears as it is generated, and **Abort request** stops it. If you do not like a reply, use **Regenerate** in the chat menu, or click the arrow to the right of the last reply for another one. Chats are saved automatically, and myTavern returns to the last chat the next time you open it. Managing, branching and exporting chats is covered in [Chats](/en/usage/chats).

![A chat with the example character Mira: her first message, two exchanges, and a tool call in the last reply](/screenshots/en/chat.png)

If the reply to your message begins with "（模拟回复）", the mock connection is still in use; follow the steps above to pick a provider and connect in the **API Connections** panel. When you get an error, see the [FAQ](/en/guide/faq).

## Temporary chat without a character

To ask the model something directly, click **Temporary Chat** on the welcome screen, or the temporary chat item in the chat menu. A temporary chat is with a blank character named Assistant and uses the current connection and preset. It is not saved and is cleared when you leave or reload the page; to keep its content, click **Export / import** in the bar above the input box. It exports to JSONL or TXT, and a JSONL file can be imported later to carry on.

## Talking to Lyra

Lyra is the assistant built into myTavern; click Lyra in the **Character Management** list to start. Ask her how something in myTavern works, where a setting is or why something does not work, or have her write or change character cards, worldbooks and presets for you.

Lyra works through tools, so three things need to be in place first:

- Install Tavern Helper. Open the **Extensions** panel, click **Manage extensions**, then **Install extension**, and enter `https://github.com/N0VI028/JS-Slash-Runner`. Lyra's tools are a Tavern Helper script.
- In the **AI Response Configuration** panel, switch the preset to Lyra.
- Set **Tool Call Recurse Limit** to 30 or more, or tick **Unlimited (until the model stops calling tools, or you stop it)** below it. The setting appears in both the **Agent** panel and the **AI Response Configuration** panel and is the same one.

Lyra asks for your consent before she reads or changes your data. How to work with her is described in [Lyra overview](/en/lyra/overview), and what the permissions mean in [Permissions](/en/agent/permissions).
