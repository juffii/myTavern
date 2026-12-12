---
strategy:
  type: selective
---
Purpose: the data folder's layout, automatic backups, backing up and moving an installation

Everything myTavern stores is in one data folder: character cards, chats, worldbooks, presets, settings, keys and extensions. By default it is the data folder inside the myTavern folder; dataDir in config.json can put it elsewhere (Administration/Configuration.md).

## The data folder

The user's data is in the user folder default-user/ inside the data folder. With user accounts on, each user has a user folder of its own, data/<handle>/, with the same contents (Administration/User accounts.md). A user folder has the same layout as a SillyTavern user folder, so its files can be exchanged with SillyTavern directly. The paths below are inside default-user/.

| Path | Contents |
|---|---|
| characters/ | characters (PNG) |
| worlds/ | worldbooks (JSON) |
| OpenAI Settings/ | presets (JSON) |
| chats/<character>/, group chats/ | chats (JSONL) |
| groups/ | group definitions |
| User Avatars/ | persona avatars |
| backgrounds/ | backgrounds |
| user/files/, user/images/, user/workflows/ | Data Bank files, generated images, ComfyUI workflows |
| settings.json | myTavern's settings: connections, personas, extension settings, World Info settings and the rest |
| secrets.json, script-secrets.json | API keys |
| extensions/ | third-party extensions |
| scratch/, storage/ | AI tools' folders: each chat's scratch folder, and the tools' own storage, such as Lyra's storage/lyra/ (Usage/Agent/Files and commands on this computer.md) |
| mt-eval/ | mt-eval's sessions |
| generations/ | chat replies the server went on receiving after their page closed, until a page writes them into the chat (Usage/Agent/Background generation.md) |
| vectors/, usage/ | Vector Storage's embeddings and Context Manager's usage statistics |
| backups/ | automatic backups |
| logs/generations/ | generation logs |

The data folder itself holds what the whole server shares: _storage/ (the user records: handles, names, roles, password hashes, avatars), cookie-secret.txt (the key of the session cookie, made when accounts are first on), _extensions/ (third-party extensions every user has; a user's own extension of the same name wins), plugins/ (server plugins), browser/ (the profile of the browser the server takes screenshots of previews with), model-pricing.json and _cache/.

A data folder from an earlier version, with a library/ folder and settings.json, extensions/, backups/ and the rest directly in it, is moved into default-user/ when myTavern first starts.

When SillyTavern's user folder is connected (stDataDir), its files are read but never written: changing one of them in myTavern saves a copy in the user folder.

## Automatic backups

Before a file is overwritten or deleted, myTavern copies it to the user folder's backups/, in a subfolder for its kind: chats, group chats, character cards, worldbooks, presets, Quick Reply sets, groups, persona avatars and deleted backgrounds. Copies of deleted files go to their own subfolders, such as chats-deleted. Each file gets at most one copy per hour, named with the date and hour in UTC, such as Chat.2026-11-26-14.jsonl. Copies older than 7 days are removed; files put in backups/ by hand are never removed.

To restore a file, stop myTavern and copy the backup over the file in the user folder, removing the date and hour from its name.

## Backing up and moving

To back up an installation, stop myTavern and copy the whole data folder. The copy contains the API keys, the password hashes and the cookie key, so keep it private. With user accounts on, Download Backup in the account panel gives a zip of the user's own folder while myTavern runs, without the API keys unless allowKeysExposure is on; an admin can download any user's from the admin panel. To move to another computer, install myTavern there and put the copied folder in place of its data folder, or point dataDir at it, then start myTavern.
