# World Info

A worldbook is a set of entries that go into the prompt on conditions: constant lore is sent every time, and entries with keywords are sent only when something related comes up in the chat. myTavern's worldbook files are SillyTavern's worldbook JSON, with every field of the entries kept as it is. This page covers how worldbooks are bound to chats, how entries are organised and edited in the explorer, when entries activate and where in the prompt they go, and how to see the activation history.

## Four ways to bind

One generation uses worldbooks from four sources; a book bound in several places is scanned only once.

| Source | Scope | Where to set it |
|---|---|---|
| Global | All chats | **Active World(s) for all chats** at the top of the **World Info** drawer, or right-click a worldbook and choose **Activate for all chats** |
| Character | All chats with that character | The globe icon **Link to World Info** in the character panel: one **Primary Lorebook**, plus any number of **Additional Lorebooks** |
| Persona | All chats using that persona | The globe icon of the current persona in the **Persona Management** drawer |
| Chat | Only the current chat | The **Chat Lore** button in the character panel |

The primary lorebook's name is written in the character card, and exporting the character card embeds that book with it. Additional lorebooks are recorded only in the local settings and are not exported with the character card.

When you import a character card with an embedded worldbook, myTavern asks whether to import it as a separate worldbook file and link it to the character. You can also do this later with **Import Card Lore** in the **More...** menu of the character panel. Even without importing, the embedded entries take effect in chats with this character. For character cards themselves, see [Character cards and personas](/en/usage/characters).

## The worldbook explorer

The lower part of the **World Info** drawer is the explorer, which looks and works much like the system's file manager: on the left is a tree of all worldbooks and folders; at the top are the address bar (back, forward, up one level, path, search) and the toolbar; in the middle is the list of what is at the current location; and the status bar at the bottom shows the number of items, the number selected and the total tokens of the selected entries.

![The World Info drawer with the example worldbook Lanternbay open: the tree of worldbooks on the left, its entries with their switch, strategy and order on the right](/screenshots/en/world-info.png)

At the top level the list holds all worldbooks. **New** in the toolbar creates a book, and **Import** reads a `.json` or `.lorebook` file; the right-click menu has **Export World Info**, **Duplicate World Info**, **Rename World Info** and **Delete World Info**. Exported files can be used directly in SillyTavern.

Inside a book, the list shows its folders and entries, with the columns Name, Type, Enable, Strategy, Position, Depth, Role, Lifespan, Order, Trigger %, Tokens and Last scan. Clicking a column header sorts by that column, clicking again reverses the order, and a third click returns to the book's own order. Common actions:

- Double-click an entry or press Enter to open its settings page; the up and down arrows in the toolbar move to the neighbouring entries.
- Click to select; hold Ctrl or Shift to select several. Selected items can be cut, copied, pasted, renamed (F2) and deleted (Del), and enabled or disabled in bulk from the right-click menu.
- Dragging onto a folder or another book moves; dragging with Ctrl held copies. In the book's own order, dragging an entry between two entries changes the arrangement.
- The **More** menu has **Fill empty Memo/Titles with Keywords** and **Apply current sorting as Order**; the latter writes the current arrangement into each entry's **Order** field.
- The search box looks through the current folder and its subfolders by title, keywords, content and UID.
- On a touch screen, a long press on a row works as a right-click and starts multiple selection.

All changes are saved automatically a moment later. The **Refresh** button reads from disk again, useful after the file was changed elsewhere.

### Folders

Entries can be put in folders, and folders can be nested. Folders are only for organising; they do not affect activation, order or insertion position. Each entry's folder is recorded in the entry's own data, which SillyTavern ignores when it reads such a file. A folder exists because of the entries in it: a new empty folder is saved only once an entry is put in it, and when the last entry is moved out the folder is gone.

### Entry types and pictures

An entry's type is decided by the extension of its title, as with a file name. A title ending in `.md`, `.json`, `.yaml`, `.html` or `.xml` makes a text entry of that format; a title without these extensions is plain text. The text type only tells editors and tools what format the content is in; for activation and sending it is always treated as text. The **New** menu lets you choose the type directly.

A title ending in `.png`, `.jpg`, `.webp` or `.gif` makes a picture entry. The picture is stored in the entry, and the **Content** field becomes the picture's caption. A picture entry activates like any other entry; once activated, the picture is sent attached to a user message at the entry's position, with the caption as that message's text. Because a picture can only travel with a message, a constant (blue) picture entry is always placed in the chat history by depth. With **Send inline media** off in the preset, only the caption is sent.

Dragging files from your computer into the list, or using **Files into this folder…** under **Import**, turns files into entries: pictures become picture entries, and text files become entries of the type matching their extension.

## Entry fields

When an entry is open, the top of the page holds its switch, its title and the fields that decide how it goes into the prompt; below are the keywords, the content and the other options.

| Field | Notes |
|---|---|
| Strategy | **Constant** (blue) always activates; **Normal** (green) activates when a keyword appears within the scan range; **Vectorized** is activated by the vector storage extension by similarity, see [Vector storage and Data Bank](/en/extensions/vectors-data-bank) |
| Position | Shown only for constant (blue) entries: before or after the character definitions, before or after the example messages, before or after the author's note, Chat history @D, or **Outlet** |
| Depth | The message depth when the position is Chat history @D: 0 is after the last message, 1 is before the last one. The default is 4 |
| Role | Whether an entry placed in the chat history is sent as System, User or AI |
| Lifespan | How long an entry placed in the chat history is kept: **Single turn** or **Persistent** |
| Order | Entries at the same position are arranged by it, higher values further back; when the budget runs short, higher values are kept first |
| Trigger % | With **Use Probability** checked, an entry that meets its conditions activates with this probability |
| Primary Keywords | The condition is met when any one of them appears. They can be plain text or regular expressions in the form `/regex/flags` |
| Logic, Optional Filter | Take effect with **Selective** checked: once a primary keyword matches, the second group of keywords is checked by **AND ANY**, **AND ALL**, **NOT ALL** or **NOT ANY** |
| Outlet Name | Filled in when the position is **Outlet**. The entry does not go into the prompt automatically; it is output only through the `{{outlet::name}}` macro, wherever the preset has that macro |
| Folder | The entry's folder; levels are separated by `/` |
| Scan Depth, Case-Sensitive, Whole Words, Group Scoring | Left empty or set to **Use global**, they follow the global activation settings; otherwise they apply to this entry only |
| Content | The entry's text; macros can be used. A line starting with `@@activate` makes the entry activate unconditionally, and `@@dont_activate` keeps it from activating |
| Non-recursable, Prevent further recursion, Delay until recursion | Control recursive scanning: not activated by other entries' content, its own content no longer activates other entries, and taking part in scanning only in the recursion stage |
| Ignore budget | Not limited by the World Info budget |
| Inclusion Group, Prioritize, Group Weight | Only one entry of the same group activates at a time. Entries with **Prioritize** checked win; otherwise one is picked at random by group weight |
| Sticky, Cooldown, Delay | Counted in messages: stays active for a number of messages after activating, does not activate again for a number of messages afterwards, does not activate until the chat reaches a number of messages |
| Filter to Characters or Tags | Applies only to the selected characters or characters with the selected tags; checking **Exclude** reverses this |
| Filter to Generation Triggers | Activates only for the selected generation types: Normal, Continue, Impersonate, Swipe, Regenerate, Quiet |
| Additional Matching Sources | Besides chat messages, also looks for keywords in the character description, character personality, scenario, persona description, character's note and creator's notes |
| Automation ID | When the entry activates, runs the Quick Replies with the same automation ID; see [Regex and Quick Replies](/en/usage/regex-quick-replies) |

## Where entries go in the prompt

Constant (blue) entries are placed by **Position**. Entries before and after the character definitions fill the two World Info placeholder entries of the preset, entries before and after the example messages join the dialogue examples, entries before and after the author's note go with the author's note, and **Outlet** entries are output by the macro. Entries positioned at Chat history @D are inserted into the chat history at the given depth.

Keyword (green) and vectorized entries do not use **Position**, **Outlet** excepted. Once activated, each is attached as a separate message after the user message that triggered it, with the role given by its **Role** field. As a result, the preset and character definition part at the start of the prompt does not change with which entries a turn triggered, and the chat history already sent stays as it was, so the prompt cache keeps hitting; see [Prompt caching](/en/extensions/prompt-caching).

Entries placed in the chat history all have a **Lifespan**. **Single turn** is the default: the entry is kept until the next user input, and if it still meets its conditions in the next turn it is attached again to the new user message. A **Persistent** entry stays in the chat history where it was added and is not added again as long as the message it sits by remains. Within a turn, the entry's text stays as it was when first sent, and the macros in it are not evaluated again.

Entries and preset prompts at the same depth in the chat history are compared directly by their own order values, lower values above. For the full assembly process, see [Presets and prompts](/en/usage/presets).

## Activation settings

**Global World Info/Lorebook activation settings** is folded at the top of the drawer; click to expand it. These settings apply to all worldbooks.

| Setting | Default | Notes |
|---|---|---|
| Scan Depth | 2 | How many messages to scan back from the newest. 0 means no scanning, and keyword entries are then never triggered |
| Context % | 25 | The World Info budget, as a percentage of the context size minus the max response length |
| Budget Cap | 0 | An absolute cap on the budget; 0 means no cap |
| Min Activations | 0 | When fewer entries than this are activated, scanning continues into earlier messages |
| Max Depth | 0 | How deep to scan at most to reach the minimum activations; 0 means no limit |
| Max Recursion Steps | 0 | The upper limit on the total number of scan passes. 0 is unlimited; 1 scans once without recursion |
| Insertion Strategy | Character Lore First | Whether entries of character worldbooks or global worldbooks come first: **Sorted Evenly**, **Character Lore First** or **Global Lore First**. Chat and persona worldbooks always come first |
| Include Names | On | Puts the speaker's name before each message when scanning |
| Recursive Scan | Off | The content of activated entries can activate further entries |
| Case Sensitive | Off | Keyword matching is case-sensitive |
| Match Whole Words | Off | A single-word keyword does not match part of another word |
| Use Group Scoring | Off | In an inclusion group, only the entries with the most keyword matches are kept |
| Alert On Overflow | Off | Shows a warning when the activated entries exceed the budget |

When the budget is exceeded, the entries further back are dropped; entries with **Ignore budget** checked are not affected.

## Scan range and tool calls

Scan depth counts messages. One model reply together with the tool calls inside it counts as one: the reply's text takes part in keyword matching, while the tool calls' arguments and results do not. Sticky, cooldown and delay are counted the same way.

Whether keyword entries activate is decided only once per turn, at the first request. Tool steps, continues, regenerations and swipes in the same turn all reuse that result; no other entries are activated midway because a tool returned new content. Only sending a new message scans again. Constant (blue) entries, outlet entries and entries that scripts activate are not bound by this and are processed on every request. For how the agent works, see the [agent overview](/en/agent/overview).

## Activation history

To find out why an entry did or did not activate, open its settings page and expand **Activation history**. It lists this entry's result in the last few scans of the current chat: the time of the scan, the generation type and the outcome, for example **Keyword matched**, **No keyword matched**, **Secondary keywords failed**, **Lost in its inclusion group**, **Failed the trigger % roll**, **Over the world info budget** or **Cooling down**. When a keyword matched, it shows which keyword it was and where it appeared (the latest message, which message back, or which field of the character card), with a short piece of the surrounding text.

The **Test scan** button simulates the scan the next message would trigger, from the current chat's state, without sending anything and without changing the sticky and cooldown counts. Use it right after adjusting keywords to see the effect.

The **Last scan** column of the list shows each entry's outcome in the most recent scan, and clicking the column header brings the activated entries to the top. Only worldbooks used by the current chat are scanned, so this column is empty for books not bound to the current chat.
