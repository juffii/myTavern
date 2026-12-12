# Backup and sync

The **Backup & sync** panel looks after all of an account's data: it downloads a backup of the whole user folder, replaces the data with a backup, and keeps the account the same on several devices. A sync goes to another myTavern or to an encrypted S3 bucket. This page describes export and import, which files a sync covers, how changes made on both sides are settled, where overwritten files go, how to undo a sync, and how to set up each of the two kinds of remote.

## Opening the panel

In **User Settings**, under **Miscellaneous**, click **Backup & sync**. The button is there whether or not [user accounts](/en/admin/accounts) are on; with accounts on, everything in the panel concerns only the signed-in user's own folder, `data/<handle>/`. The panel reads the sync's state when it opens.

## Downloading a backup

**Download backup** gives a zip of the current user's whole user folder, whose contents are described in [Data and backups](/en/admin/data-and-backups). The zip holds no API keys: `secrets.json`, `script-secrets.json`, the copies left by the key migration and the sync's key file `sync/secrets.json` are all left out, unless `allowKeysExposure` is on in `config.json`. With `backups.allowFullDataBackup` set to `false` the download is refused. With accounts on, **Download backup** in the account panel gives the same file.

## Importing a backup

**Import backup…** replaces the current user's data with a backup zip. After you pick the file, a confirmation dialog opens; once you confirm, the server goes through these steps:

1. It reads the zip's directory. If even one entry would land outside the user folder (a path containing `..`, an absolute path starting with `/`, or a drive letter), the whole zip is refused and nothing changes. Symbolic links in the zip are skipped.
2. It unpacks what is to be imported to one side first. A damaged zip stops here, and the existing data is untouched.
3. It packs the existing data (except `backups` and `sync`, which are not replaced) into `backups/import/before-import-<time>.zip`, then puts the unpacked files in its place. The time is UTC, written as `year-month-day_hour-minute-second`. This copy is kept for 30 days.
4. It opens the user again on the new data. The page that started the import and every other open page of this user reload.

The import replaces everything in the user folder except the following:

| Contents | After the import |
|---|---|
| `backups` | Kept. The zip's `backups` is merged in, except its `backups/sync` and `backups/import` (another device's sync backups and import copies) |
| `sync` | Kept: the sync's pairings, remotes and state are not affected by an import; the zip's `sync` is not imported |
| `secrets.json`, `script-secrets.json` | The existing ones are kept by default. Only with **Also import the API keys in the zip** ticked, and when the zip has these files, are they replaced by the zip's |

The files in the zip may also all sit inside one folder (such as `default-user/characters/…`); that outer folder is then left off.

### Importing a SillyTavern backup

SillyTavern's user backup has the same layout as a myTavern user folder: its character cards, chats, worldbooks, presets, quick replies, themes, backgrounds and persona avatars are imported as they are. Only `settings.json` differs, since SillyTavern's settings file has another format than myTavern's. myTavern recognises SillyTavern's settings file, and rather than overwrite its own settings with it, reads it the way **Re-import from SillyTavern** does: SillyTavern's connection profiles are added, the World Info settings, the global worldbooks, the personas and the selected preset are overwritten, and every other setting stays as it was; see [Using SillyTavern data](/en/guide/sillytavern-data#re-importing-settings-and-keys-from-sillytavern). With the API keys ticked, the keys in SillyTavern's `secrets.json` are added with the connection profiles; without, the connection profiles come without keys. In this case the existing `settings.json`, `secrets.json` and `script-secrets.json` are all kept.

### Storage quotas

With accounts on and a storage quota on the user, a zip whose files to import are more than the space left is refused, and nothing changes. The data from before the import is kept as a copy for 30 days, and counts toward the quota during that time.

## What a sync covers

A sync covers these contents of the user folder:

| Contents | Synced |
|---|---|
| `characters`, `chats`, `group chats`, `groups`, `worlds`, `OpenAI Settings`, `QuickReplies`, `User Avatars`, `backgrounds`, `themes`, `user/files`, `user/images`, `settings.json` | Yes |
| `secrets.json`, `script-secrets.json` | Only with **Include API keys** ticked |
| `extensions` | Only with **Include extensions** ticked |
| `thumbnails`, `vectors`, `backups`, `usage`, `generations`, `logs`, `scratch`, `storage`, `mt-eval`, `hidden.json`, `builtin.json`, `startup-modules.json`, `previews.json`, and the sync's own `sync` folder | Never |

What the table does not list (such as `user/workflows`) is not synced either. A sync never follows a symbolic link, and temporary files that are still being written are never synced.

## How changes on both sides are settled

Each pairing of two sides remembers the files both had at the end of their last sync (each file's content hash and size). At the next sync, each file is settled by how it changed on each side since that record:

| Case | Result |
|---|---|
| Changed on one side only (created included) | The change goes to the other side |
| Deleted on one side, unchanged on the other | Deleted on the other side too |
| Deleted on one side, changed on the other | The changed file stays, and comes back to the side that deleted it |
| Changed to the same content on both sides, or deleted on both | Nothing travels; only the record is updated |
| Changed to different content on both sides | Settled by the rules below |

A chat changed on both sides (`chats/<character>/*.jsonl` and `group chats/*.jsonl`) is compared by its messages:

- When one side's messages are the start of the other side's (the other side simply carried on), the longer one wins, with no copy.
- When the messages went apart, both chats are kept: the chat here stays as it is, and the other side's version is saved as a new chat in the same folder, named after the original with the other device's name and the time added, such as `Some chat (Desktop 2026-12-12 10-30).jsonl`. This new chat then syncs like any other file, so after the sync both sides have both chats. When a group chat forks, the new chat is also added to its group's list of chats.

For any other file the side with the newer modification time wins, and the other side's version is kept (see the next section). The two machines' clocks may disagree: at the start of every sync myTavern measures how far the other side's clock is from this one's (another myTavern gives its time in its answer, a bucket's storage service in the `Date` of its answers), and converts the modification times to this clock before comparing them.

A chat that a reply is being generated into is skipped by that sync, and a file that a page changes during the sync is left for the next one. **left for later** in the panel says how many there were.

## Where overwritten files go

Nothing is lost by a sync: every file a sync overwrites or deletes is first moved under `backups/sync/<time>_<id>/files/` in the user folder, with its relative path kept. The time is the UTC time the sync started. Files overwritten or deleted on another myTavern go into the `backups/sync` of the user folder there. With a bucket as the remote, the bucket's version that lost a conflict is downloaded into `other-side/` in this sync's folder here, as the bucket keeps no old versions itself.

Each sync's folder also holds `journal.jsonl`, which records in order what that sync changed here; undo reads it. These folders are kept for 30 days, then deleted on their own; the 7-day rule of the [automatic backups](/en/admin/data-and-backups#automatic-backups) does not apply to them.

## Undoing the last sync

Each remote has **Undo last sync**, which acts on the latest sync with that remote that changed files here:

- the files it overwrote or deleted are restored to their versions from before the sync;
- the new files it brought are moved away (into the undo's own folder in `backups/sync`);
- the current versions the undo replaces are kept in the undo's own folder as well, so the undo loses nothing either.

Undo changes only this side. The restored files count as the newest versions: the next sync carries them to the other side, where the versions they overwrite go into that side's `backups/sync` as usual. Once a sync's folder is deleted after 30 days, that sync can no longer be undone; a sync that was undone cannot be undone again.

## Syncing with another myTavern

Two devices that both run myTavern can sync directly, such as a desktop and a laptop at home. Below, the side being synced with is called A and the side that runs the sync B. Only B needs to reach A; A does not need to reach B.

1. On A, open **Backup & sync** and click **Make a pairing code**. The panel shows a code such as `ABCD-EFGH` and the addresses A can be reached at: the address the browser opened A with, and when A listens on every network interface (`host` is `0.0.0.0`) its addresses on the local network. The code works once, and for 10 minutes.
2. On B, open **Backup & sync**, click **Add a myTavern**, enter A's address and the code, give A a name (it appears in the names of forked chats), and click **Pair**.
3. Once paired, A shows in B's list, and B in A's list (marked **syncs with this account (paired here)**). Click **Sync now** on B to run the first sync.

When pairing, A hands B a long-lived key that belongs to the account that made the code on A. The handles of the two accounts need not be the same. B keeps the key in `sync/secrets.json` in its user folder and never sends it to a page afterwards; A keeps only its hash. B calls A's sync routes with this key. Those routes accept the key alone, with no access password or sign-in on A, and the key does nothing on any other route of A. It can read and write only the files a sync covers (the table above), and only in the user folder of the account it was paired with. Wrong codes or keys are limited to 10 per minute from one address.

A's address can be one on the local network (`http://192.168.1.20:8100`) or an `https` address through a tunnel, see [Remote access](/en/admin/remote-access). For an address starting with `http://` the panel says that what is synced travels unencrypted on the network; outside your own network, use `https`.

Removing the remote on either side ends the pairing: **Remove** on B tells A to drop the pairing too (when A cannot be reached for the moment, it is dropped on B only); after **Unpair** on A, B's old key is refused. Neither side's data is deleted by this.

**Include API keys** and **Include extensions** must be ticked on both devices for those files to sync; when only one side ticks them, those files are left alone on both.

## Syncing with an S3 bucket

Any S3-compatible storage that supports conditional writes can be a remote, such as Amazon S3, Cloudflare R2, or a MinIO of your own. Several devices that all add the same bucket as a remote stay the same through it; they do not need to reach each other.

Click **Add an S3 bucket** and fill in:

| Field | Contents |
|---|---|
| Name | The name shown in the list |
| Endpoint | The storage service's address, such as `https://s3.eu-central-1.amazonaws.com` or `https://<account>.r2.cloudflarestorage.com` |
| Region | The bucket's region; `us-east-1` when left empty, `auto` for R2 |
| Bucket | The bucket's name |
| Key prefix | The prefix under which myTavern's data goes in the bucket, such as `mytavern/`; one bucket can hold several unrelated sets of data under different prefixes |
| Path-style addressing | Addresses written as "endpoint/bucket/key" rather than "bucket.endpoint/key"; MinIO and some other services need it |
| Access key id, Secret access key | The access key the storage service gave you, with the right to read, write, delete and list the objects under this prefix |
| Passphrase | The passphrase of the encryption; every device must use the same one |

**Test** checks three things: that the bucket can be reached; that the storage service supports conditional writes (myTavern writes a temporary test object, checks that writes with `If-None-Match` and `If-Match` conditions are refused when the condition fails, and deletes it); and, when the bucket already has myTavern's data, that the passphrase opens it. A service without conditional writes cannot be used: with two devices syncing at the same time, one's changes would silently overwrite the other's. **Add** makes the same checks first, then writes the bucket's header object when the bucket has no data yet.

The secret access key and the passphrase are kept in `sync/secrets.json` in the user folder and never sent to a page again.

### What is in the bucket

Everything is encrypted on the server before it is uploaded; the storage service sees only how many objects there are, their sizes and their times. Under the key prefix there are three kinds of object:

| Object | Contents |
|---|---|
| `mytavern-sync.json` | The only object that is not encrypted: the random salt and the parameters with which the key is made from the passphrase, and a check value encrypted with the key |
| `manifest` | The encrypted manifest: each synced file's path, content hash, size, modification time and the device that wrote it, and the devices' names |
| `objects/<name>` | One encrypted object per distinct file content. The name comes from the content hash through HMAC and says nothing about which file it is; identical content is stored once, and an object is never rewritten once written |

The key is made from the passphrase with scrypt, and two keys are derived from it, one to encrypt and one to name objects; the encryption is AES-256-GCM. When two devices sync at the same time, the manifest is saved with a conditional write: the device that writes second finds that the manifest has changed, reads it again and merges its changes in, so both devices' changes are kept. Objects that the manifest no longer names are deleted once they are more than a day old.

### A lost passphrase

The passphrase is not stored in the bucket, and there is no way to recover it. Without it nobody can read the data in the bucket, you included; the data on each device itself is not affected. You can then remove the remote on every device, choose a new key prefix (or empty the bucket) with a new passphrase, and add it again.

When the passphrase is wrong, the panel says that it is not the passphrase the bucket was set up with. When the passphrase is right but an object does not decrypt, the panel says that the data in the bucket is damaged or was changed by something other than myTavern; the two are never confused.

## Options

| Option | Default | Effect |
|---|---|---|
| Sync automatically | On | Syncs with every remote 60 seconds after the user's last change, and checks for the other side's changes every 5 minutes. The timing runs on the server, so syncs happen with the page closed too |
| Include API keys | Off | Syncs `secrets.json` and `script-secrets.json` |
| Include extensions | Off | Syncs the `extensions` folder |

**This device's name** is the computer's name by default. With a bucket as the remote, it is the name used in the names of chats forked from this device's versions on the other devices.

One user has one sync running at a time. When the server stops in the middle of a sync, what was done is complete on both sides (every file is written as a temporary file first, and renamed into place once written), and the next sync finishes the rest without taking the half-done work for new changes or deletions.

## User accounts and private addresses

With accounts on, a user who is not an admin can sync only with public addresses, not with private or local ones (`127.0.0.1`, `192.168.*`, `10.*` and so on), and the same holds for a bucket's endpoint. The server's owner can set `"sync": { "allowPrivateAddressesForUsers": true }` in `config.json` to let every user sync with such addresses, see [Configuration (config.json)](/en/admin/configuration#backup-and-sync). Admins are not limited by this, and neither is anyone while accounts are off.

With a storage quota on the user, a sync that would bring more here than the space left stops before writing any file, and the panel says why; the same holds when the other side is a myTavern whose account there has a quota.
