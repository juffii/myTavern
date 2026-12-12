---
strategy:
  type: selective
---
Purpose: User Settings, themes and custom CSS, chat display options, backgrounds, the welcome page

How myTavern looks and behaves is set in User Settings (the user-cog icon on the top bar) and the Backgrounds panel. These settings belong to the user and apply to every chat. The search box at the top of User Settings filters the panel to the matching settings.

## Language and theme

The UI language is chosen at the top of User Settings. A UI theme is a saved set of colors and display settings: themes can be chosen, saved as a new theme, updated with the current settings, imported, exported and deleted. Theme Colors sets the colors of text, quotes, backgrounds, borders and shadows, and the sliders set the font scale, chat width, blur strength and text shadow width. Custom CSS adds style rules to the whole interface, for changes the theme settings do not cover.

## Display and behavior

Most options are switches that work as in SillyTavern. Some of the commonly used ones:

| Option | What it does |
|---|---|
| Send on Enter | Automatic sends with Enter on a computer and adds a line on phones; Enabled always sends; Disabled never does |
| # Messages to Load | how many messages a chat shows before older ones are loaded (0 shows all); Reload Chat redraws the open chat |
| Chat Timestamps, Message IDs, Message Timer, Show Message Token Count, Model Icon | extra information on each message |
| Auto-load Last Chat | opens the last chat when myTavern starts |
| Click to Edit, Auto-Expand Message Actions, Swipe # for All Messages | how message buttons and editing behave |
| Quick 'Continue' and Quick 'Impersonate' buttons | buttons next to the input box |
| Forbid External Media | blocks pictures and other media from other sites in messages |
| Reduced Motion, No Blur Effect, No Text Shadows | lighter visuals for slow devices |
| Char List Subheader | shows a field from the character card's advanced definitions, such as the character version, in the character list |

## Backgrounds

The Backgrounds panel shows the available backgrounds. Clicking one sets the background for all chats, and right-clicking locks it to the current chat; the button at the top unlocks the chat's background again. Fit chooses how the picture fills the window: Classic, Cover, Contain, Stretch or Center. Backgrounds can be pictures (png, jpg, webp, gif, bmp) or videos (mp4, webm), and they are the files in data/default-user/backgrounds. "Add Background" uploads files there and makes the last one the global background; the buttons on a background lock or unlock it for the chat, rename it (the extension stays) or delete it, a copy going to the backups.

## The welcome page

When no chat is open, the welcome page lists the recent chats. Each one can be pinned, renamed or deleted, and Recent Chats Settings sets how many are shown and whether the list starts collapsed. Any character can be made the welcome page assistant from its More menu; Temporary Chat then starts a chat with that character that is not saved and is cleared when the page is left or reloaded.
