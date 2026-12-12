---
strategy:
  type: selective
---
Purpose: Backup & sync: downloading and importing a backup of an account (a SillyTavern backup too), syncing an account with another myTavern or an encrypted S3 bucket, what a sync covers, conflicts, where overwritten files go, undo, pairing, bucket encryption, the options

The Backup & sync panel is in User Settings, under Miscellaneous, with user accounts on or off. Everything in it concerns the signed-in user's own folder (Administration/Data and backups.md).

## Backup download and import

Download backup gives a zip of the whole user folder. It leaves out the API keys (secrets.json, script-secrets.json and the sync's sync/secrets.json) unless allowKeysExposure is on in config.json, and is refused with backups.allowFullDataBackup set to false.

Import backup… replaces the user's data with a backup zip, after a confirmation:

- A zip with any entry that would land outside the folder (a path with .., an absolute path, a drive letter) is refused whole, and nothing changes. Symbolic links in it are skipped. A zip whose files all sit in one folder (default-user/…) is unwrapped.
- The zip is unpacked to one side first: a damaged zip changes nothing.
- The data as it was (everything but backups and sync) is packed into backups/import/before-import-<UTC time>.zip, kept 30 days, and the unpacked files take its place. Every open page of the user reloads.
- What stays: backups (the zip's own backups are merged in, except its backups/sync and backups/import), sync (pairings and remotes), and secrets.json and script-secrets.json unless "Also import the API keys in the zip" is ticked and the zip has them.
- A SillyTavern user backup has the same layout. Its settings.json is SillyTavern's: myTavern keeps its own settings and runs SillyTavern's through the same import as Re-import from SillyTavern (connection profiles added; World Info settings, global worldbooks, personas and the selected preset overwritten), with the keys from SillyTavern's secrets.json only when the box is ticked.
- With accounts on and a storage quota, a zip larger than the space left is refused.

## What a sync covers

| Synced | Paths |
|---|---|
| always | characters, chats, group chats, groups, worlds, OpenAI Settings, QuickReplies, User Avatars, backgrounds, themes, user/files, user/images, settings.json |
| with "Include API keys" | secrets.json, script-secrets.json |
| with "Include extensions" | extensions |
| never | thumbnails, vectors, backups, usage, generations, logs, scratch, storage, mt-eval, hidden.json, builtin.json, startup-modules.json, previews.json, sync, and anything not listed above |

Symbolic links and files still being written are never synced.

## How changes are settled

Each pairing remembers what both sides had at the end of their last sync. A file changed on one side only goes to the other; a deletion goes over when the other side did not change the file; deleted on one side and changed on the other, the changed file stays and comes back. Changed on both sides to the same content, nothing moves.

Changed on both sides differently:

- A chat (chats/<character>/*.jsonl, group chats/*.jsonl): when one side's messages are the start of the other's, the longer wins with no copy. When they went apart, the chat here stays and the other side's version is saved beside it as a new chat named "<name> (<other device> <YYYY-MM-DD HH-MM>)", which then syncs like any file, so both sides end with both chats; a forked group chat is added to its group's chat list.
- Any other file: the newer modification time wins. The clock difference between the two machines is measured at the start of each sync and corrected for.

A chat a reply is being generated into is skipped that time; a file changed during the sync waits for the next.

## Where overwritten files go, and undo

Every file a sync overwrites or deletes is first moved to backups/sync/<UTC time>_<id>/files/<path> on the side it happened on (another myTavern keeps its own). With a bucket, the bucket's losing version of a conflict is downloaded to other-side/<path> in that folder. journal.jsonl there lists the changes. These folders are kept 30 days.

Undo last sync (per remote) restores what the latest sync with that remote overwrote or deleted here and moves away the files it brought; the current versions it replaces go into the undo's own folder. The restored files count as newest, so the next sync carries them to the other side. A sync can be undone once, and not after its folder is gone.

## Another myTavern as the remote

1. On the device to sync with (A): Make a pairing code. It shows a code like ABCD-EFGH and the addresses A is reachable at; the code works once, for 10 minutes.
2. On the other device (B): Add a myTavern, with A's address, the code and a name for A; Pair.
3. Sync now on B.

Only B needs to reach A: a local-network address, or an https address through a tunnel (Administration/Remote access.md). Over plain http the panel warns that the content travels unencrypted. A gives B a long-lived key bound to the account that made the code; B keeps it in sync/secrets.json and never sends it to a page, A keeps only its hash. The key opens A's sync routes alone (past A's site password and login), touches only the synced paths of that one account, and works nowhere else. The two accounts' handles may differ. Remove on B or Unpair on A ends the pairing. "Include API keys" and "Include extensions" must be ticked on both devices.

## An S3 bucket as the remote

Add an S3 bucket asks for: name, endpoint, region (us-east-1 when empty, auto for R2), bucket, key prefix, path-style addressing (MinIO needs it), access key id, secret access key and a passphrase (the same on every device). Test checks the connection, that the service honours conditional writes (If-None-Match / If-Match on PutObject; a service without them is refused, as two devices could overwrite each other), and that the passphrase opens data already there. The secret key and passphrase are kept in sync/secrets.json.

Everything is encrypted on the server before upload (AES-256-GCM, key from the passphrase by scrypt). Under the prefix: mytavern-sync.json (unencrypted: salt and parameters, a check value), manifest (encrypted map of path, hash, size, time, device), objects/<HMAC of the content hash> (one encrypted object per distinct content, never rewritten). The manifest is written conditionally; a device that loses the race re-reads and merges. Objects no manifest names are deleted after a day.

A lost passphrase cannot be recovered: the bucket's data is unreadable to anyone, the devices' own data is unaffected; start over with a new prefix and passphrase. A wrong passphrase and a damaged bucket give different messages.

## Options

| Option | Default | Effect |
|---|---|---|
| Sync automatically | on | every remote synced 60 s after the user's last change, and every 5 minutes; timers run on the server |
| Include API keys | off | secrets.json, script-secrets.json |
| Include extensions | off | extensions |

This device's name (the computer's name by default) is the name other devices see in a bucket's forked chats. One sync runs at a time per user; a sync interrupted by a server stop is finished by the next one without mistaking its half-done work for changes.

With accounts on, a user who is not an admin cannot sync with private or local addresses unless config.json sets "sync": { "allowPrivateAddressesForUsers": true } (Administration/Configuration.md). With a storage quota, a sync that would go over it stops before writing.
