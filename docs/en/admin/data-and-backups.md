# Data and backups

Everything you have in myTavern is stored in one data folder, by default `data` inside the myTavern folder. This page describes what that folder holds, which backups myTavern keeps on its own and for how long, what the generation log records, how to back up or move a whole installation, and which files must not be given to others.

## What the data folder holds

Where the data folder is depends on `dataDir` in `config.json`, see [Configuration (config.json)](/en/admin/configuration). Neither it nor `config.json` is part of the code, so updating myTavern does not touch them.

Your data is in the user folder `default-user` inside the data folder. With [user accounts](/en/admin/accounts) on, each user has a user folder of its own, `data/<handle>/`, and the default user's is `default-user`; every user folder holds the same things, and `default-user` stands for them below. A user folder's layout and file formats are those of a SillyTavern user data folder:

| Location | Contents |
|---|---|
| `default-user/characters` | Character cards (PNG files), and the characters' expression image folders |
| `default-user/chats` | Chats: one folder per character, one JSONL file per chat |
| `default-user/worlds` | Worldbooks |
| `default-user/OpenAI Settings` | Presets |
| `default-user/groups`, `default-user/group chats` | Groups and group chats |
| `default-user/User Avatars` | Persona avatars |
| `default-user/backgrounds` | Background images |
| `default-user/QuickReplies` | Quick reply sets |
| `default-user/themes` | Themes |
| `default-user/user` | Files and images that extensions store, including Data Bank attachments and generated images |
| `default-user/extensions` | Installed third-party extensions, one folder each |
| `default-user/vectors` | Vector Storage indexes |
| `default-user/backups` | Automatic backups, see the next section |
| `default-user/hidden.json` | The names of SillyTavern items deleted or renamed in myTavern |

The character cards, worldbooks and presets that show read-only from SillyTavern are not here; they stay in SillyTavern's own folder. Only the ones you changed in myTavern have a copy in the user folder, see [Using SillyTavern data](/en/guide/sillytavern-data).

The user folder also holds these files of myTavern's own:

| Location | Contents |
|---|---|
| `default-user/settings.json` | All the settings of the interface: connections, the current preset, personas, World Info settings, global regex scripts, extension settings and so on |
| `default-user/secrets.json`, `default-user/script-secrets.json` | API keys and proxy passwords, stored in plain text |
| `default-user/logs/generations` | The generation log |
| `default-user/usage` | A usage record of every model request, one file per month; the Context Manager's usage statistics come from here |
| `default-user/scratch`, `default-user/storage` | The folders kept for AI tools: a scratch folder per chat in `scratch`, a folder of its own per tool in `storage` |
| `default-user/generations` | Chat replies the server went on receiving after their page closed, deleted once a page has written them into the chat; see [Background generation](/en/agent/background-generation) |
| `default-user/builtin.json`, `default-user/startup-modules.json`, `default-user/previews.json` | Small files in which myTavern records its state |

The data folder itself holds what the whole server shares:

| Location | Contents |
|---|---|
| `_storage` | The user records: each user's handle, name, role, whether it is enabled, the hash of its password, and its avatar |
| `cookie-secret.txt` | The key the sign-in session cookie is signed with, made the first time user accounts are on |
| `_extensions` | Third-party extensions every user has; when a user's own `extensions` has one of the same name, that user gets their own |
| `plugins` | SillyTavern server plugins |
| `model-pricing.json`, `models-dev.json` | The model price table and a cached copy of its data source |
| `browser` | The user data of the browser the server takes screenshots of previews with |
| `_cache` | Caches: thumbnails of avatars and backgrounds, downloaded tokenizer files and the local embedding model |
| `cache-rule-checks.json` | The record of the cache rule documentation checks |

When you update from an earlier version, myTavern's first start moves the contents of the old `library` folder, and the files and folders that sat directly in the data folder such as `settings.json`, `secrets.json`, `extensions` and `backups`, into `default-user`; a line starting with `[data] Moved` in the startup window lists what was moved. If a file cannot be moved because another program has it open, myTavern says which file and exits; close that program and start again, and the move goes on.

## Automatic backups

Before myTavern overwrites or deletes one of your files, it copies the original into the user folder's `backups`. Character cards, chats, worldbooks, presets, quick reply sets, groups and group chats are backed up, and so are deleted background images; settings and keys are not.

Backups are sorted into folders by kind (the locations below are in `default-user`):

| Folder | Contents |
|---|---|
| `backups/chats/<character>` | A chat as it was before it was saved |
| `backups/chats-deleted/<character>` | Deleted chats |
| `backups/characters` | A character card as it was before it was edited, given a new avatar, renamed or deleted |
| `backups/worlds`, `backups/presets`, `backups/quick-replies` | Worldbooks, presets and quick reply sets as they were before being changed or deleted |
| `backups/groups`, `backups/group-chats` | Groups and group chats as they were before being changed |
| `backups/groups-deleted`, `backups/group-chats-deleted`, `backups/user-avatars`, `backups/backgrounds` | Deleted groups, group chats, persona avatars and background images |
| `backups/sync`, `backups/import` | Files a sync overwrote or deleted, and the copies of the data from before a backup import, each kept for 30 days; see [Backup and sync](/en/admin/sync) |

A backup file is named after the original with a time stamp added, as `name.year-month-day-hour.extension`, for example `Some chat.2026-12-11-08.jsonl`. The time stamp is in UTC, not local time.

Each file gets at most one backup per hour, holding what it looked like before the first change in that hour. A chat that went on all afternoon therefore leaves the version from the start of each hour, not one per message.

Backups are kept for 7 days. A cleanup runs shortly after the server starts and every 24 hours after that, deleting backup files whose time stamp is more than 7 days old. Files without such a time stamp in their name, files placed directly in `backups` itself, and `backups/sync` and `backups/import`, which keep their files for 30 days by a rule of their own, are not affected by this rule, so anything you want to keep longer can be renamed or copied elsewhere.

The interface has no function for restoring a backup. To restore one, close the chat concerned or stop the server, copy the backup file back into the matching folder of the user folder, remove the time stamp from its name, and reload the page. For example, copy `default-user/backups/chats/Some character/Some chat.2026-12-11-08.jsonl` to `default-user/chats/Some character/Some chat.jsonl`.

## Generation log

For every request sent to the model, myTavern writes a text file to `default-user/logs/generations` with the full prompt that went out, the model's response, and the model, time taken and token usage. The file names start with the time, and only the newest 200 are kept. The matching line in the startup window ends with the file's path.

How much is recorded depends on `logGenerations` in `config.json`: `summary` is the default behaviour above, `full` also shows the full content in the startup window, and `off` shows nothing and writes no files. When a reply is not what you expected, these files tell you what the model actually received.

## Backing up an installation

Only two things need backing up: the data folder and `config.json`. Stop the server and copy them elsewhere; while the server runs, files may be in the middle of being written, so it is better not to copy them then. If `dataDir` points somewhere else, back up that place.

`_cache` can be left out; its contents are made or downloaded again when needed. If SillyTavern is installed on the computer, the character cards, worldbooks and presets that show read-only are in SillyTavern's folder and need their own backup.

Each user can also download a backup of their whole user folder from **Backup & sync** in **User Settings**, and replace their data with a backup there; see [Backup and sync](/en/admin/sync). With user accounts on, each user can also click **Download Backup** in the account panel to get a zip archive of their whole user folder, without stopping the server; an admin can download any user's backup from the admin panel. The archive leaves out the API keys unless `allowKeysExposure` is on in `config.json`, and with `backups.allowFullDataBackup` set to `false` it cannot be downloaded. See [User accounts](/en/admin/accounts#the-account-panel).

## Moving to another place or another computer

1. Stop the server.
2. Get myTavern's code in the new place, see [Installation and updating](/en/guide/installation).
3. Copy the old data folder and `config.json` into the new myTavern folder.
4. Start it. On Windows, `Start.bat` installs the dependencies and builds the page by itself.

When moving to another computer, also check the paths in `config.json`. If the SillyTavern folder that `stDataDir` points at does not exist on the new computer, the characters that showed read-only do not appear; the chats with them are still in the user folder, but cannot be opened until the character cards are back. A chat opened on a folder remembers that folder's absolute path, so it no longer finds the folder if the new computer has no such path.

## Files not to share

::: warning Keys are stored in plain text
`secrets.json` and `script-secrets.json` in the user folder hold your API keys as they are, and `config.json` may hold the access password. When asking for help or sharing, do not send anyone these files, the whole data folder, or an archive of it.
:::

These files also hold private content, so think before sending them:

- The chats in `default-user/chats`, `default-user/group chats` and `default-user/backups`.
- The generation log in `default-user/logs/generations`, which contains full prompts, that is, character cards, worldbooks, personas and chat content.
- `default-user/settings.json`, which has your persona descriptions and the addresses of your connections.
- `browser`, the user data of the browser the server takes screenshots with.
- `_storage` and `cookie-secret.txt`: the first holds the hashes of the users' passwords, and whoever has the second can forge a sign-in session of any user.

To share a character card, worldbook or preset with someone, use the export function each has in the interface; the resulting file contains no keys, settings or chats.
