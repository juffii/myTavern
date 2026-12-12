# Appearance and settings

This page covers what the **User Settings** panel contains: the interface language, themes and appearance, the chat display and message handling options, plus how backgrounds are set and where all of these settings are saved.

## The user settings panel

Click the person-with-gear icon in the top bar to open the **User Settings** panel. At its top are the **Language:** dropdown and the **Search Settings** box; type into the box and the panel shows only the options whose names match. Below are three columns: themes and appearance on the left, **Character Handling** and **Miscellaneous** in the middle, and **Chat/Message Handling**, **AutoComplete Settings** and **STscript Settings** on the right.

Every option takes effect and is saved as soon as you change it; there is no confirm button.

## Interface language

The **Language:** dropdown has four entries: **Default**, English, 简体中文 and 繁體中文. **Default** follows the browser's language, and shows English when the browser's language is not Chinese. The page reloads after you choose. The choice is kept in the current browser, so another browser or device needs it set again.

## Themes and appearance

**UI Theme** stores a whole set of appearance settings as a theme file. The dropdown switches themes; the buttons next to it update the current theme and save it as a new one; the three buttons to the right of the heading import, export and delete a theme. Theme files are JSON with the same fields as SillyTavern's theme files and are stored under `data/default-user/themes`. A theme records the colours, blur and shadows, font scale, chat width, avatar style, chat style, most of the switches under "Chat display" below, and the custom CSS.

The main appearance settings:

| Setting | Options or range | Default |
|---|---|---|
| Avatar Style | Circle, Square, Rounded, Rectangle | Circle |
| Chat Style | Flat, Bubbles, Document | Flat |
| Notifications | Where notifications appear: left, centre or right, at the top or the bottom | Top Center |
| Chat Width | Width of the chat area as a percentage of the screen, 25 to 100 | 50 |
| Font Scale | 0.5 to 1.5 | 1 |
| Blur Strength | How strongly panel backgrounds are blurred, 0 to 30 | 10 |
| Text Shadow Width | 0 to 5 | 2 |

The **Theme Colors** drawer has ten colours: Main Text, Italics Text, Underlined Text, Quote Text, Shadow Color, Chat Background, UI Background, UI Border, and the blur tints of user messages and AI messages.

Further appearance switches are **Reduced Motion**, **No Blur Effect**, **No Text Shadows**, **Waifu Mode** and **Compact Input Area (Mobile)**. On a slower device, turning on **No Blur Effect** and **Reduced Motion** lightens rendering.

Styles written in the **Custom CSS** box in the middle column apply to the whole interface; they take effect when the cursor leaves the box and are saved with the theme.

## Re-importing from SillyTavern

When a SillyTavern folder is configured, **Miscellaneous** has a **Re-import from SillyTavern** button. It adds SillyTavern's connection profiles with their API keys as new connection profiles, and overwrites the World Info settings, global lorebooks, personas and selected preset; a confirmation first lists every item added and overwritten. See [Using SillyTavern data](/en/guide/sillytavern-data) for the details.

## Backgrounds

Backgrounds have a panel of their own: click the landscape icon in the top bar to open the **Backgrounds** panel. It lists the images in the `data/default-user/backgrounds` folder; PNG, JPG, WebP, GIF and BMP are supported. **Add Background** at the top of the panel uploads images, several at a time: each is saved in that folder and becomes the global background, replacing an image of the same name. Image files put into the folder directly show after the page is reloaded. Extensions can add backgrounds there as well.

A click on an image makes it the global background; a right click locks it to the current chat, which then uses it whenever it is open while other chats keep the global background. When a chat has a locked background, the panel shows an **Unlock this chat's background** button. The dropdown at the top right of the panel chooses how the image is fitted: Classic, Cover, Contain, Stretch or Center.

Hovering over an image shows a row of buttons in its corner. **Lock** and **Unlock** lock it to the current chat or release it, and appear only while a chat is open. **Rename Background** changes the file name and keeps the extension; a name already taken leaves it unchanged. **Delete Background** deletes the file after asking; when it was the global background, the image next to it in the list takes its place. A deleted image is backed up first; see [Data and backups](/en/admin/data-and-backups).

## Chat display

The switches in the lower part of the left column control what is shown on each message; all are unchecked by default:

| Option | Effect |
|---|---|
| Message Timer | Shows how long each reply took to generate |
| Chat Timestamps | Shows the time of each message |
| Model Icon | Shows an icon for the API that generated the message |
| Message IDs | Shows the message number |
| Show Message Token Count | Shows the token count of each message |
| Hide Chat Avatars | Hides avatars in chat messages |
| Auto-Expand Message Actions | Shows all message action buttons directly instead of behind "…" |
| Swipe # for All Messages | Shows the swipe number on every message, not only the last |
| Click to Edit | Clicking the message text starts editing |

**Characters Hotswap** controls whether the favourite characters' avatars are shown at the top of the **Character Management** panel; see [Character cards and personas](/en/usage/characters).

The style in which tool calls are shown inside messages is not in this panel but under **Message rendering** in the **Agent** panel; see [Chats](/en/usage/chats).

## Chat and message handling

**Chat/Message Handling** in the right column controls how chats load, how input works and how message text is rendered:

| Option | Effect | Default |
|---|---|---|
| # Messages to Load | How many of the latest messages are shown when a chat opens; earlier ones load with **Show more messages** at the top of the chat; 0 means all | The slider starts at 100; all messages load until you adjust it |
| Send on Enter | **Disabled**: Ctrl + Enter sends; **Automatic (PC)**: Enter sends on a computer and starts a new line on a touch device; **Enabled**: Enter always sends | Automatic (PC) |
| Quick 'Continue' button, Quick 'Impersonate' button | Keeps the button to the right of the input box | Unchecked |
| Gestures | On a touch device, swiping the last message left or right switches or generates swipes | Checked |
| Auto-load Last Chat | Opening the page returns to the chat you were last in | Checked |
| Auto-scroll Chat | Keeps the chat scrolled to the bottom while a reply is generated | Checked |
| Auto-fix Markdown | Automatically corrects malformed Markdown in replies | Unchecked |
| Forbid External Media | Images and other media from other domains in messages are not loaded | Unchecked |
| Show tags in responses | Shows `<` and `>` in messages as plain text instead of rendering them as HTML | Unchecked |

The **AutoComplete Settings** drawer adjusts autocomplete for slash commands and macros: when it shows, how it matches, its colour style, which key selects an item, its font scale and its width. **STscript Settings** holds the two default flags of the STscript parser, **STRICT_ESCAPING** and **REPLACE_GETVAR**.

## Character handling and miscellaneous

The middle column has few options. **Char List Subheader** chooses whether the character list shows the **Character Version** or **Created by** next to a name, and **Show avatar filenames** shows the card's file name in the list. **Lorebook Import Dialog** is checked by default and asks whether to import the worldbook when a card with an embedded worldbook is imported; unchecked, only a short notice is shown. The **Reload Chat** button reads the current chat again and redraws it.

## Advanced Formatting

The letter "A" icon in the top bar opens the **Advanced Formatting** panel. Its settings that concern message handling are **Custom Stopping Strings** (written as a JSON array of strings), **Tokenizer**, **Start Reply With**, and the prefix, suffix and separator of reasoning text under **Reasoning Formatting**. Greyed-out options in the panel have no effect.

## Where settings are saved

User settings are saved in `data/default-user/settings.json` on the server, so every browser and device connected to the same myTavern shares one set of settings; after a change in one page, other open pages follow. Theme files and background images are under `data/default-user/themes` and `data/default-user/backgrounds`.

A few pieces of interface state are kept only in the current browser and are not synchronised with the settings: the interface language, which panels are pinned, the sort order of the character list, the chats pinned on the welcome screen, and which chat was open last.

For backing up and moving these files, see [Data and backups](/en/admin/data-and-backups).
