# Character cards and personas

This page covers the character list, importing, exporting, creating and editing character cards, the worldbooks, regex scripts and scripts bound to a card, and how the personas that stand for you are created and bound.

## The character list

Click the card icon on the right of the top bar to open the **Character Management** panel. The lock at the top of the panel pins it so that it stays open; the list button under it, **Select/Create Characters**, returns to the character list at any time.

Above the list is a row of controls: **Create New Character**, **Create New Group**, **Import Character from File**, **Import content from external URL**, the sort dropdown and the search bar toggle. The sort orders are A-Z, Z-A, Newest, Oldest, Favorites, Recent, Most chats, Least chats, Most tokens, Least tokens and Random; the default is A-Z. The search bar matches character names, tags and creator's notes. Below it is the filter bar: the star shows only favourite characters, and a tag shows only the characters carrying it; several tags can be selected together. The grid button under the filter bar switches between list and grid view, and the count next to it shows how many characters match out of the total.

Clicking a character opens its most recent chat, or starts one if it has none, and switches the panel to that character's edit form. Group chats are listed before the characters; see [Chats](/en/usage/chats).

A fresh install already lists the built-in character Lyra; see the [Lyra overview](/en/lyra/overview). If a SillyTavern data directory is configured, its characters appear in the list too; see [Using SillyTavern data](/en/guide/sillytavern-data).

## Importing and exporting

Click **Import Character from File** and choose files; several can be selected at once. The file formats are the same as SillyTavern's:

| Format | Contents | Avatar |
|---|---|---|
| PNG | An image with embedded card data | The image |
| JSON | Card data, including Pygmalion's gradio format | The default avatar |
| YAML (`.yaml`, `.yml`) | An Oobabooga character file; its name, `context` and `greeting` are read | The default avatar |
| CHARX | An archive used by RisuAI and others, holding `card.json` and the images it refers to | The icon named main in the archive, else the first icon |
| BYAF | A Backyard AI archive with the character and its scenarios | The character's first image |

Card data in the V1, V2 and V3 specifications can all be read; when a PNG holds both V2 and V3 data, V3 is read. An imported card loses its favourite mark.

Besides the card itself, what an archive carries is put where SillyTavern puts it:

- The expression images in a CHARX file become the character's expression images, under `data/default-user/characters/<character name>`; its background images go to the `backgrounds` folder inside that, and its other images to `data/default-user/user/images/<character name>`.
- Each scenario of a BYAF file is imported as a chat of the character, with your messages under the current persona's name, and the character opens on the first imported chat. The scenarios' background images go to `data/default-user/user/images/<card file name>` and become the backgrounds of their chats. The character's other images go to `data/default-user/characters/<character name>`, to pick by hand.
- The expression images a RisuAI card keeps in its data as base64 are saved as expression images too, and removed from the card.

Cards are stored as PNG files under `data/default-user/characters`. The file name comes from the character's name, with a number appended when the name is taken.

Click **Import content from external URL** and enter links or IDs in the box, one per line, to import several at once. These sources are supported:

| Source | What to enter |
|---|---|
| Chub character | A link, or an ID of the form `creator/character` |
| Chub lorebook | A link, or an ID of the form `lorebooks/creator/lorebook`; it is imported as a worldbook |
| JanitorAI character | A link or the UUID |
| Pygmalion.chat character | A link or the UUID |
| AICharacterCards.com character | A link, or an ID of the form `AICC/author/character` |
| RisuRealm character | A link |
| Perchance character | A link, or an ID of the form `Name~id.gz` |
| Any other site | A direct link to a PNG or JSON card, or a JSON worldbook |

myTavern's server downloads the file, which is then imported as a file from disk would be. JanitorAI's download API is behind Cloudflare's protection and may refuse a server running in a data centre.

If the imported card has an embedded worldbook, a dialog asks whether to import it as a worldbook of its own and link it to the character; when a worldbook of that name already exists, the button reads **Overwrite**. After **Skip**, you can still choose **Import Card Lore** from the **More...** menu of the character form later. Without importing, chats still use the entries of the card's embedded worldbook directly. To avoid being asked each time, uncheck **Lorebook Import Dialog** in the user settings; a short notice is shown instead.

In the character form, click **Export and Download** and choose PNG or JSON. The exported card embeds the current contents of its linked primary worldbook, and a PNG is written with both V2 and V3 data.

## Creating and editing

Click **Create New Character**, fill in the name and the other fields, click the avatar to choose a PNG image, and finish with the **Create Character** button.

Editing an existing character needs no manual save: when the cursor leaves a field, the change is written to the card file. Before each overwrite the old file is backed up; see [Data and backups](/en/admin/data-and-backups). Click the avatar to replace the image, which must be a PNG. The card's token count is shown under the character's name; **Permanent** is the part sent with every request.

The form itself shows **Creator's Notes**, **Description** and **First message**. The other fields are behind the book icon, **Advanced Definitions**:

| Label | Card field | Notes |
|---|---|---|
| Description | `description` | The character's main definition |
| First message | `first_mes` | The first message of a new chat |
| Alternate Greetings | `alternate_greetings` | Alternative first messages to switch between |
| Main Prompt | `system_prompt` | Replaces the preset's main prompt |
| Post-History Instructions | `post_history_instructions` | Replaces the preset's post-history instructions |
| Created by | `creator` | Not sent to the model |
| Character Version | `character_version` | Not sent to the model |
| Creator's Notes | `creator_notes` | Shown in the character list; not sent to the model |
| Tags to Embed | `tags` | Tags written into the card, comma-separated |
| Personality summary | `personality` | A brief description of the personality |
| Scenario | `scenario` | Circumstances and context of the interaction |
| Character's Note | `extensions.depth_prompt` | Text inserted into the chat history at **@ Depth** with the chosen **Role**; the depth defaults to 4 |
| Talkativeness | `extensions.talkativeness` | How likely the character is to speak in group chats; 0.5 by default |
| Examples of dialogue | `mes_example` | Shows how the character speaks |

Fields in a card that myTavern does not know are kept as they are when the card is saved.

## Alternate greetings

Click **Alt. Greetings** to the right of the **First message** heading to open the window. **Add** creates a greeting, the up and down arrows reorder them, and **Delete** removes one. In a new chat the first message is the **First message**, and the alternate greetings are its swipes, switched with the arrows beside the message; see [Chats](/en/usage/chats).

## A hint in an empty chat

A new chat with a character that has no first message starts empty. A card can give such an empty chat a hint: the middle of the chat shows the character's name, a line of text and a few prompts to click. Clicking a prompt writes it into the message box, where you can change it before sending. The hint goes with the first message. It is not part of the chat, and nothing of it is sent to the AI. Lyra's card uses it.

The hint is in the card's `data.extensions.mytavern.new_chat`. There is no editor for it yet; it is written into the card's JSON. It is a text, or an object with `text` and `prompts`, or one of those for each interface language:

```json
"extensions": {
  "mytavern": {
    "new_chat": {
      "en": { "text": "Ask me about the harbour.", "prompts": ["What ships are in today?", "Tell me about the tides"] },
      "zh-cn": { "text": "可以问我港口的事。", "prompts": ["今天有哪些船进港？", "给我讲讲潮汐"] }
    }
  }
}
```

With languages, the page takes its own language (such as `zh-cn`), then the language without its region (`zh`), then `en`, and failing those the first one. Up to 6 prompts are shown. A card without the field leaves an empty chat blank, as SillyTavern does.

When the card carries Tavern Helper scripts and Tavern Helper is not installed, a line under the hint says so, with an **Install Tavern Helper** button.

## Tags and favourites

Type a tag name into the tag field under the avatar and press Enter to add a tag to the character; click the cross on a tag to remove it. These tags are stored in myTavern's settings and are separate from the **Tags to Embed** written into the card. Until a character has tags set here, the list shows the tags embedded in the card.

Click the star button, **Add to Favorites**, to mark a character as a favourite. Favourites can be filtered with the star. **Characters Hotswap** in the user settings controls whether a row of favourite characters' avatars is shown at the top of the panel; clicking one switches to that character.

## Worldbooks, regex and scripts

The globe icon, **Link to World Info**, chooses worldbooks for the character. The **Primary Lorebook** is recorded in the card and embedded on export; **Additional Lorebooks** can be several, are recorded in myTavern's settings and are not exported with the card. The passport icon next to it, **Chat Lore**, binds a worldbook to the current chat. For how worldbooks work see [World Info](/en/usage/world-info).

A card can embed regex scripts. The first time such a character is opened, myTavern asks whether to allow them; you can change this later in the regex section of the **Extensions** panel. See [Regex and quick replies](/en/usage/regex-quick-replies).

Tavern Helper scripts embedded in a card are loaded and managed by the Tavern Helper extension; see [Tavern Helper](/en/extensions/tavern-helper).

## Duplicating, renaming and deleting

**Duplicate Character** creates a new card with the same contents; chats are not copied.

**Rename** in the **More...** menu changes the character's name inside the card; the card's file name and existing chats stay as they are. To rename the file as well, use the command in the input box:

```text
/rename-char New Name
```

This command also renames the card file and the chat folder, and updates group members and persona connections. With `chats=true`, the name on this character's messages in old chats is changed to the new one too.

**Delete Character** asks for confirmation; with **Also delete the chat files** checked, all of the character's chats are deleted with it. The deleted card and chats are backed up first.

The **More...** menu has two more items: **Convert to Persona** creates a persona from the character's name, avatar and description; **Set / Unset as Welcome Page Assistant** makes this character's first message appear on the welcome screen.

## Personas

A persona is who you are in a chat. Click the smiley icon in the top bar to open the **Persona Management** panel. The current persona's name is used as your name in chats, and its description goes into the prompt.

The left side of the panel lists the personas, with search, sorting, pages and a grid view; clicking one makes it the current persona. Click **Create** and enter a name to get a new persona with the default avatar.

The row of buttons under **Current Persona** on the right is, in order: rename, set this name on all user messages of the current chat, link a worldbook, change the image, duplicate, and delete. A worldbook linked to a persona is active whenever that persona is in use.

**Position**, below **Persona Description**, decides where the description goes in the prompt:

| Option | Effect |
|---|---|
| None (disabled) | The description is not sent |
| In Story String / Prompt Manager | Placed where the preset has the persona description |
| Top of Author's Note / Bottom of Author's Note | Attached before or after the author's note; for the author's note see [Chats](/en/usage/chats) |
| In-chat @ Depth | Inserted into the chat history at the given depth and role; the depth defaults to 2 |

The three buttons under **Connections** bind the persona at different scopes:

- **Default** makes it the default persona for new chats.
- **Character** locks it to the current character, so opening that character's chats switches to it.
- **Chat** locks it to the current chat.

When a chat opens, the chat lock is used first, then the character lock, then the default persona. A character can have one locked persona by default; with **Allow multiple persona connections per character** checked under **Global Settings**, it can have several, and a popup lets you choose when a chat opens. **Global Settings** has two more options: **Show notifications on switching personas**, and **Auto-lock a chosen persona to the chat**, which locks whichever persona you select in a chat to that chat.

**Backup** at the top right of the panel exports all personas to one JSON file and **Restore** imports such a file; **Usage Stats** shows figures such as message counts, word counts and generation time. Persona names, descriptions and connections are stored in `data/default-user/settings.json`; the avatars are stored under `data/default-user/User Avatars`.
