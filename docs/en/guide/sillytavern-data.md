# Using SillyTavern data

myTavern runs on its own and does not need SillyTavern installed. When SillyTavern is on the same computer, its character cards, worldbooks and presets show up in myTavern directly, with no import, and SillyTavern's files are never changed. This page explains how myTavern finds SillyTavern's folder, which data shows up, what happens when you change it, which data belongs to myTavern alone, and how to import files by hand when there is no SillyTavern.

## Finding SillyTavern's folder

What myTavern looks for is SillyTavern's user data folder, the level that holds the `characters`, `worlds` and `OpenAI Settings` subfolders. It is usually `SillyTavern/data/default-user`, not SillyTavern's install root.

When the server starts, it settles on this folder in the following order and uses the first that has a value:

1. The environment variable `ST_DATA_DIR`.
2. `stDataDir` in `config.json`.
3. Auto-detection. It checks `D:/sillytavern/SillyTavern/data/default-user`, `D:/SillyTavern/data/default-user`, `C:/SillyTavern/data/default-user`, and `SillyTavern/data/default-user` next to the myTavern folder, in that order, and takes the first one that has a `characters` subfolder.

On the first start, the detected path is written to `stDataDir` in `config.json` and used from then on. If SillyTavern is installed somewhere else, enter the path in `config.json` yourself and restart myTavern:

```json
{
  "stDataDir": "D:/SillyTavern/data/default-user"
}
```

Use forward slashes in the path. Once the folder is found, the startup window shows one more line, ending in the path in use:

```text
SillyTavern characters, world books and presets (read-only): D:\SillyTavern\data\default-user
```

Without this line, the folder was not found. If a path is set but that folder has no `characters` subfolder, myTavern reports no error and simply runs as if there were no SillyTavern.

## Data that shows up read-only

Once the folder is found, three kinds of data appear in the same lists as myTavern's own:

| Data | Where it is in SillyTavern |
|---|---|
| Character cards | PNG files in `characters` |
| Worldbooks | JSON files in `worlds` |
| Presets | JSON files in `OpenAI Settings` |

They are read straight from SillyTavern's folder, not copied. A character card you add or change in SillyTavern shows in myTavern after you reload the page. Characters' expression images are read the same way.

myTavern never writes anything into SillyTavern's folder, so both can run at the same time.

## Editing, deleting and renaming

Every change to this data lands in myTavern's own library, the `data/default-user` folder.

When you edit an item, myTavern saves a copy of the same name in its own library and writes the change to the copy. When an item of the same name exists on both sides, myTavern shows the one in its own library. So once a character card has been edited in myTavern, each side has its own version: SillyTavern's stays as it was, and later changes made to it in SillyTavern no longer show in myTavern.

When you delete an item, myTavern deletes the copy in its own library, if there is one, and marks SillyTavern's file as hidden so that it no longer appears in the lists; SillyTavern's file itself stays. The hidden names are kept in `data/default-user/hidden.json`. To bring an item back, stop the server, remove its name from that file and start again.

When you rename an item, myTavern saves it under the new name in its own library and hides the original one in SillyTavern. When a character is renamed, its chats in myTavern move with it.

## Data that is myTavern's own

Apart from those three kinds, all data belongs to myTavern alone, is stored in the `data` folder, and is not shared with SillyTavern:

- Chats, including the chats with SillyTavern's characters. Chats that already exist in SillyTavern do not show in myTavern, and chats held in myTavern do not appear in SillyTavern.
- Groups and group chats.
- Personas and their avatars, backgrounds, quick replies and themes.
- Settings and API keys. myTavern does not read SillyTavern's `settings.json` or `secrets.json` when it starts: connections, the selected preset, World Info settings and global regex scripts start from their defaults. When you want them, **Re-import from SillyTavern** in **User Settings** brings over the connection profiles with their API keys, the personas, the World Info settings and the selected preset; see the next section.
- Extensions. myTavern keeps third-party extensions in its own folder, so they have to be installed in myTavern separately, see [Installing extensions](/en/extensions/installing).

Where each kind of data sits in the `data` folder is described in [Data and backups](/en/admin/data-and-backups).

## Re-importing settings and keys from SillyTavern

When a SillyTavern folder is configured, **Miscellaneous** in **User Settings** has a **Re-import from SillyTavern** button. It first shows a confirmation that lists, under **Added** and **Overwritten**, what the import will do; only when you confirm does myTavern's server read SillyTavern's `settings.json` and `secrets.json` and import them, after which the page reloads.

What is added is connection profiles. Every chat completion profile of SillyTavern's **Connection Profiles**, and the current connection (unless the selected profile already stands for it), becomes a new connection profile with the same name as in SillyTavern; when myTavern already has a profile of that name, the new one gets ` (2)`, ` (3)` and so on, and the existing one is left alone. Each profile brings the API keys of its source from `secrets.json` as new keys, with the one it used in SillyTavern selected, and a reverse proxy's password comes along too. A source myTavern has no connection type for, such as Text Completion, is not imported, and the confirmation lists it.

Only four things are overwritten: the World Info settings (depth, budget, recursion and the other options), the global lorebooks, all personas with the current persona, and the selected preset (when the library has that preset). Persona avatars are copied from SillyTavern's `User Avatars` when myTavern has no file of that name yet. Other settings and the existing connection profiles and keys stay as they are. The import can be run again; each run adds the connection profiles once more.

## Bringing other data over from SillyTavern

myTavern's library uses the same folder layout and file formats as SillyTavern's user data folder, so this data can be brought over with the import functions of the interface, or by copying files. After copying files, reload the page to see them.

| Data | How |
|---|---|
| Chats | Copy the folders named after characters from SillyTavern's `chats` into `data/default-user/chats`; a single chat can also be imported with **Import Chat** in the **Manage chat files** window |
| Groups | Copy the files in `groups` and `group chats` into the folders of the same names under `data/default-user` |
| Personas | In SillyTavern's **Persona Management**, click **Backup** to export a file, then click **Restore** in the same panel of myTavern; the avatar images are in `User Avatars`, to be copied to `data/default-user/User Avatars` |
| Global regex scripts | Export them in SillyTavern, then click **Import** in myTavern's Regex settings |
| Quick replies | Click **Import set** in the Quick Reply settings, or copy the files in `QuickReplies` to `data/default-user/QuickReplies` |
| Themes | Click **Import a theme file** in **User Settings** |
| Backgrounds | Upload them with **Add Background** in the **Backgrounds** panel, or copy the files in `backgrounds` to `data/default-user/backgrounds` |

## Without SillyTavern

When there is no SillyTavern on the computer, `stDataDir` stays empty and you import all data into myTavern's own library:

- Character cards: click **Import Character from File** in the **Character Management** panel and choose PNG, JSON, YAML, CHARX or BYAF files, or click **Import content from external URL** to import by link from Chub and other sites.
- Worldbooks: click **Import** in the **World Info** panel and choose JSON files.
- Presets: click **Import preset** in the **AI Response Configuration** panel and choose a JSON file.

If you have a SillyTavern user data folder copied from another computer, you can also put it anywhere on this computer and point `stDataDir` at it; the effect is the same as having SillyTavern installed here. For each panel in detail, see [Characters](/en/usage/characters), [World Info](/en/usage/world-info) and [Presets](/en/usage/presets).
