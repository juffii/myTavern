---
strategy:
  type: selective
---
Purpose: the data folder's layout, automatic backups, backing up and moving an installation

Everything myTavern stores is in one data folder: character cards, chats, worldbooks, presets, settings, keys and extensions. By default it is the data folder inside the myTavern folder; dataDir in config.json can put it elsewhere (Administration/Configuration.md).

## The data folder

The library subfolder has the same layout as a SillyTavern user folder, so its files can be exchanged with SillyTavern directly.

| Path | Contents |
|---|---|
| library/characters/ | characters (PNG) |
| library/worlds/ | worldbooks (JSON) |
| library/OpenAI Settings/ | presets (JSON) |
| library/chats/<character>/, library/group chats/ | chats (JSONL) |
| library/groups/ | group definitions |
| library/User Avatars/ | persona avatars |
| library/backgrounds/ | backgrounds |
| library/user/files/, library/user/images/, library/user/workflows/ | Data Bank files, generated images, ComfyUI workflows |
| settings.json | myTavern's settings: connections, personas, extension settings, World Info settings and the rest |
| secrets.json, script-secrets.json | API keys |
| extensions/, plugins/ | third-party extensions and server plugins |
| workspace/ | the working folder of AI tools |
| vectors/, usage/ | Vector Storage's embeddings and Context Manager's usage statistics |
| backups/ | automatic backups |
| logs/generations/ | generation logs |

When SillyTavern's user folder is connected (stDataDir), its files are read but never written: changing one of them in myTavern saves a copy in myTavern's library.

## Automatic backups

Before a file is overwritten or deleted, myTavern copies it to backups/, in a subfolder for its kind: chats, group chats, character cards, worldbooks, presets, Quick Reply sets, groups and persona avatars. Copies of deleted files go to their own subfolders, such as chats-deleted. Each file gets at most one copy per hour, named with the date and hour in UTC, such as Chat.2026-11-26-14.jsonl. Copies older than 7 days are removed; files put in backups/ by hand are never removed.

To restore a file, stop myTavern and copy the backup over the file in the library, removing the date and hour from its name.

## Backing up and moving

To back up an installation, stop myTavern and copy the whole data folder. The copy contains the API keys, so keep it private. To move to another computer, install myTavern there and put the copied folder in place of its data folder, or point dataDir at it, then start myTavern.
