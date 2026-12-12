---
strategy:
  type: selective
---
Purpose: managing characters; each field and whether it is sent; a character's worldbooks, scripts and regexes

A character holds a character's definition: its name, description, greetings and other fields, and optionally a bound worldbook, scripts and regexes. Characters are PNG images with the data embedded, or JSON files, the same format SillyTavern uses.

## Managing characters

Character Management on the top bar lists the characters, with search, tags, favorites, sorting and a grid view. "Import Character from File" takes the formats SillyTavern takes: PNG and JSON characters, YAML (Oobabooga), CHARX and BYAF (Backyard AI). A CHARX file's expression images become the character's expressions, its backgrounds go to the backgrounds folder inside the character's expression folder and its other images to data/default-user/user/images/<name>; a BYAF file's scenarios become chats of the character, with their backgrounds. "Import content from external URL" takes links or IDs, one per line, from Chub (characters and lorebooks), JanitorAI, Pygmalion.chat, AICharacterCards.com, RisuRealm and Perchance, or a direct link to a PNG or JSON character or a JSON worldbook on any site. When a character has an embedded worldbook, myTavern asks whether to import it too. A character's menu offers adding it to favorites, export (PNG or JSON), duplicate, Convert to Persona, set or unset as the welcome page assistant, and delete, optionally together with its chats. Exporting embeds the character's primary lorebook in the file.

Characters are stored in data/default-user/characters, next to SillyTavern's own characters folder, which myTavern only reads.

## The fields

Most fields are sent to the AI, each at the place the preset gives its marker:

| Field | How it is used |
|---|---|
| Name | the character's name, {{char}} |
| Description | sent at the preset's Char Description marker |
| First message | the opening message of every new chat |
| Alternate greetings | other openings; swiping the first message switches between them |
| Creator's notes | shown to the user only, never sent |
| Personality summary | sent at Char Personality (Advanced Definitions) |
| Scenario | sent at Scenario |
| Examples of dialogue | sent at Chat Examples; each example starts with a <START> line |
| Main Prompt, Post-History Instructions | Prompt Overrides: replace the preset's main prompt and post-history instructions; {{original}} keeps the preset's own text inside |
| Character's Note | inserted into the chat at a depth and role in every chat with this character (@ Depth) |
| Talkativeness | how often the character speaks in group chats with natural order; not sent |
| Tags, creator, version, Tags to Embed | metadata; not sent |
| data.extensions.mytavern.new_chat | myTavern's own, in the card's JSON only (no editor, not among the card's files): what a chat without messages shows in its middle under the character's name. A text, or { text, prompts } (up to 6 prompts; clicking one writes it into the message box), or one of those per interface language ({ "en": …, "zh-cn": … }; the page's language, then its base language, then en, then the first). It goes with the first message, is no part of the chat and is never sent. Under it a card with Tavern Helper scripts gets an Install Tavern Helper button while that extension is missing |

Advanced Definitions shows token counts. Permanent tokens are the ones sent with every request, whatever happens in the chat.

## The character's worldbooks

A character can bring several worldbooks into its chats. The primary lorebook (the globe button, "Link to World Info") is bound to the character and is embedded when the character is exported. Additional lorebooks are active in the character's chats too, but are not embedded. Besides these, a single chat can have its own chat lorebook (from the chat's menu), and global worldbooks from the World Info panel apply to every chat. All active books are scanned together (Usage/World Info/Entries and activation.md).

## Scripts and regexes in a character

A character can also carry Tavern Helper scripts and scoped regexes. They do not run until the user allows them: the first time such a character is opened, Tavern Helper asks about its scripts and the Regex extension about its regexes (Extensions/Tavern Helper/Scripts.md, Extensions/Regex.md).
