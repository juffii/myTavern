# User accounts

Several people can share one myTavern: with user accounts on, each person signs in to an account of their own and has their own character cards, chats, settings and API keys, which the others cannot see. The accounts' data format, the login page, the account panel and the admin panel are SillyTavern's. This page explains how to turn accounts on, whom the existing data belongs to, the login page and the two panels, what each user has, what is shared, what only admins can do, what to do about a forgotten password, and sessions, sign-in through a proxy and the limits on attempts.

## Turning accounts on

Accounts are off by default. Add one key to `config.json` and restart myTavern:

```json
{
  "enableUserAccounts": true
}
```

The environment variable `MYTAVERN_ACCOUNTS=1`, set when starting, does the same and takes precedence over `config.json`. The related keys are listed in [Configuration (config.json)](/en/admin/configuration).

While accounts are off, every request belongs to the default user, the interface shows no account buttons, and opening `/login` leads back to the home page. If you turn accounts off again later, every user's folder stays, but the interface shows only the default user's data again.

## The default user and the existing data

The data folder always has a default user, with the handle `default-user`, the name `User`, the role of admin, and no password. All the data from before accounts were turned on belongs to it and is in `data/default-user/`; turning accounts on neither moves nor changes it.

The default user cannot be deleted. Only the default user sees the character cards, worldbooks and presets that show read-only from the SillyTavern folder `stDataDir` points at; other users do not, see [Using SillyTavern data](/en/guide/sillytavern-data).

Right after accounts are turned on, the default user is the only one, and it has no password, so opening the page goes straight in as before; see [Automatic sign-in](#automatic-sign-in).

## The login page

With accounts on, someone who is not signed in and opens myTavern is taken to `/login`. The login page shows a tile for every enabled user with its avatar, name and handle. Clicking a user without a password signs in at once; clicking a user with one shows a password field, a **Login** button and **Forgot password?** under the tile.

![The login page: tiles of two users; the chosen one has a password, with the password field, "Forgot password?" and Login below](/screenshots/en/login.png)

Errors appear under the form, such as **Incorrect credentials**, **User is disabled** or **Too many attempts**. The login page is in Chinese or English, after the browser's language or the interface language chosen in **User Settings**.

With `enableDiscreetLogin` set to `true` in `config.json`, the login page lists nobody and asks for the handle and password instead.

**Logout** in **User Settings** takes the page to `/login?noauto=true`. With `noauto`, none of the automatic sign-ins below happens, so you can sign in as another user.

### Automatic sign-in

When someone who is not signed in opens the login page, myTavern tries these ways in, which ask for nothing, in this order:

1. When the data folder has only one user and it has no password, it signs in as that user.
2. With `sso.autheliaAuth` or `sso.authentikAuth` on, when the request comes from a trusted proxy and names a user, it signs in as that user; see [Sign-in through a proxy](#sign-in-through-a-proxy).
3. With `perUserBasicAuth` on, it signs in as the user whose handle and password were entered in the browser's login prompt.

## What each user has

Each user has a folder of its own, `data/<handle>/`, laid out as a SillyTavern user data folder. It holds:

- character cards (`characters`), chats (`chats`, `group chats`), groups (`groups`), worldbooks (`worlds`), presets (`OpenAI Settings`), persona avatars (`User Avatars`), backgrounds, quick reply sets and themes;
- the settings, `settings.json`, and the API keys, `secrets.json` and `script-secrets.json`;
- the third-party extensions the user installed (`extensions`);
- files that extensions store, Data Bank attachments and generated images (`user`), and the Vector Storage indexes (`vectors`);
- automatic backups (`backups`), the generation log (`logs/generations`) and the usage record (`usage`);
- the AI tools' folders `scratch` and `storage`, and replies generated in the background (`generations`).

What each folder holds in detail is described in [Data and backups](/en/admin/data-and-backups). Users cannot see each other's data, and connections, the selected preset, extension settings and usage statistics are each user's own as well.

When an admin creates a user, myTavern makes `data/<handle>/` and puts in what every new user gets: the built-in character Lyra with her worldbook and preset, SillyTavern's default preset, the default settings, and the ComfyUI workflows.

## What all users share

These belong to the whole server and are the same for every user:

- The third-party extensions in the data folder's `data/_extensions`, which every user has. When a user's own `extensions` has one of the same name, that user gets their own. See [Installing and managing extensions](/en/extensions/installing).
- The SillyTavern server plugins in `data/plugins`, see [Server plugins](/en/extensions/server-plugins).
- The model price table, `model-pricing.json`, and the record of the cache rule source checks, see [Context Manager](/en/extensions/context-manager) and [Prompt caching](/en/extensions/prompt-caching).
- Everything in `config.json`, such as `allowShell` and `allowKeysExposure`.

## What only admins can do

With accounts on, only admins can do the following; the server refuses the requests of other users (403):

- Using the admin panel: creating, disabling and deleting users, promoting and demoting them, and changing another user's name, avatar or password or downloading their backup.
- Running commands and background commands (which also needs `allowShell`), reading and writing files outside the user's own `scratch` and `storage`, using Git on folders, opening or adding folders for a chat, and previewing ports of this computer and folders other than the tools' own. See [Files and commands on this computer](/en/agent/files-and-commands).
- **Re-import from SillyTavern**.
- Installing extensions for all users, and updating and deleting the shared extensions.
- Changing model prices (the price table, syncing and the billing defaults), and running or switching the cache rule source checks.

The server also does not tell users who are not admins where its folders are, such as the SillyTavern folder, the server plugins folder and the price table file.

What a user who is not an admin sees change in the interface: **User Settings** has no **Admin Panel** and no **Re-import from SillyTavern**; **Open folder…** and **Add folder…** in the **Agent** panel are unavailable, with the reason that folders and commands on this computer are for admins only; the extension manager has no **Install for all users**, shared extensions have no update and delete buttons, and automatic updates skip shared extensions; the model prices in **Context Manager** can only be viewed, with a line saying only an admin may change them, and the cache rule source checks can neither be run nor switched. When the tools of Lyra or another app need this computer (running a command, reading or writing files outside their own folders, previewing a port), the result they get is the server's refusal, which says that this account may not do that.

## The account panel

With accounts on, the top of the **User Settings** panel has three buttons: **Account**, **Admin Panel** (shown to admins only) and **Logout**. With accounts off, none of them shows.

**Account** opens the account panel:

- At the top is **Hi, \<name\>**, with a pencil button next to it that changes the display name.
- The buttons under the avatar set a picture as the avatar, which is used as it is, without cropping, or remove the picture you set; then the avatar of your default persona shows, or the default picture when there is none.
- Below are the handle, the role (Admin or User), the creation time, and whether the account has a password.
- **Change Password** asks for the current password, except from an admin; leaving the new password empty removes the password. After a password change, the user's sessions on other devices and browsers end.
- **Download Backup** downloads a zip archive of `data/<handle>/`, named `<handle>-yyyymmdd-hhmmss.zip`. The archive leaves out the API keys (`secrets.json`, `script-secrets.json` and the copies kept when keys were migrated) unless `allowKeysExposure` is on in `config.json`. With `backups.allowFullDataBackup` set to `false`, the download is refused.
- **Reset Settings** asks for the password, then replaces `settings.json` with the default settings and reloads the page. Character cards, chats and the rest of the data are left alone.
- **Reset Everything**: the server prints a six-digit reset code in its startup window; once the code and the password are entered in the panel, the user's whole folder is wiped and given what every new user gets. The code is valid for 5 minutes. This cannot be undone, so download a backup first.

When the account has no password, leave the password fields empty.

## The admin panel

**Admin Panel** has two pages.

**Manage Users** lists every user with its avatar, name, handle, role, status and creation time. The avatar can be set and removed, and the buttons next to it change the name, enable or disable the user, promote it to admin or demote it to user, download its backup, change its password, and delete it. Deleting asks you to type the user's handle to confirm, and can also delete the user's data folder; without that, the user record is deleted and `data/<handle>/` stays where it is. When a user is disabled, its open pages, the replies being generated for it and its background commands stop at once, and it can no longer sign in.

**New User** takes a display name, a user handle, a password and its confirmation. The handle is filled in from the name, with lowercase letters, digits and dashes only, and can be changed. The password can be left empty. On creation, myTavern makes `data/<handle>/` with what every new user gets.

The server refuses:

- disabling, demoting or deleting yourself;
- deleting the default user;
- a handle an existing user has;
- as a handle, a name myTavern itself uses in the data folder: `_cache`, `_storage`, `_extensions`, `_uploads`, `plugins`, `browser`, `library`, `workspace`, `extensions`, `vectors`, `backups`, `usage`, `generations`, `logs`, `scratch`, `storage`;
- as a handle, the name of a folder that is already in the data folder and belongs to no user.

## A forgotten password

Click **Forgot password?** on the login page, and myTavern's server prints a six-digit recovery code in its startup window, as `User, your password recovery code is: 123456`. Enter the code and a new password on the login page; the password is changed and you are signed in. The code is valid for 5 minutes, and only someone who can see the server's startup window can get it.

An admin can also set a new password for a user directly in the admin panel.

When no admin can get in, stop myTavern and run this in the myTavern folder:

```bash
npm run recover -- <handle> <new password>
```

It sets the user's password to the new one; without a new password, it removes the user's password. A disabled user is enabled again at the same time. It finds the data folder through `dataDir` in `config.json` (or the environment variable `MYTAVERN_DATA_DIR`), and does not change the user's role.

## Sessions

After signing in, the browser keeps a session cookie. The key it is signed with is in `data/cookie-secret.txt`, made the first time accounts are on. How long a session lasts depends on `sessionTimeout` in `config.json`, in seconds:

- A positive number: the session ends that many seconds after it was last renewed. Loading the page renews it, and so does an open page every 10 minutes.
- `0`: it ends when the browser closes.
- A negative number (the default `-1`): 400 days, the longest a browser keeps a cookie.

A session ends early when the user's password is changed elsewhere, when the user is disabled or deleted, or when the session expires. An open page then goes to the login page. Signing in as another user in another tab of the same browser reloads the other tabs.

When several users have signed in on the same browser one after another, the browser keeps each user's last opened chat, startup list, pinned chats and cached pictures and character cards apart.

## Before opening access

::: warning Tunnels and reverse proxies on this computer
With accounts on, when the data folder has only one user and it has no password, anyone who opens the login page is signed in as that user; with several users, a user without a password can be entered with one click on the login page.

myTavern decides whether other devices can reach it by `host` alone. The start-up check only runs when `host` is not `127.0.0.1`, `localhost` or `::1`: then, with accounts on and no site password `auth`, a single enabled admin without a password stops the start, with a hint to set one with `npm run recover`; users without a password who are not admins only get a warning. When a tunnel client or reverse proxy runs on the same computer as myTavern, `host` stays `127.0.0.1` and the requests it passes on look to myTavern as if they came from this computer, so the check does not happen.

So before exposing myTavern through a tunnel or reverse proxy with accounts as its only protection, give every admin a password (better, every user), or keep the site password `auth`.
:::

Other ways to open access and what to watch for are described in [Remote access](/en/admin/remote-access).

## Sign-in through a proxy

When myTavern sits behind a reverse proxy that handles the login, myTavern can accept the user the proxy names:

| Key | Request header read |
|---|---|
| `sso.autheliaAuth` | `Remote-User` (Authelia) |
| `sso.authentikAuth` | `X-Authentik-Username` (Authentik) |

The name in the header is lowercased and compared with the handles; when the matching user exists and is enabled, it is signed in. Signing in through a proxy never creates a user. These headers are used only on requests from an address in `sso.trustedProxies`, a list of IP addresses or CIDR ranges, by default `["::1", "127.0.0.1"]`; `["*"]` trusts any address. The default trusts every program on this computer, a local tunnel client included: turn these keys on only when that proxy is the only way in and it overwrites these headers when a client sends its own.

The other way is `perUserBasicAuth`. It needs the site password `auth` and accounts on; with it, the browser's login prompt no longer takes the user name and password of `auth` but a user's handle and password, and signs in as that user. Users without a password, and disabled users, cannot sign in this way.

## Limits on attempts

Failed attempts from one address are limited; past the limit the server answers 429 and says in the response how long to wait:

| Key | Default | What it limits |
|---|---|---|
| `rateLimiting.basicAuthMaxAttempts` | 5 per minute | failed attempts at the site password (the browser's login prompt) |
| `rateLimiting.accountsLoginMaxAttempts` | 5 per minute | sign-in attempts on the login page, cleared by a successful sign-in |
| `rateLimiting.accountsRecoverMaxAttempts` | 5 per 5 minutes | asking for recovery codes and entering a wrong one |
| `rateLimiting.accountsResetMaxAttempts` | 5 per 5 minutes | entering a wrong code in **Reset Everything** |

`0` means no limit. Attempts are counted by the address the connection comes from; through a tunnel or reverse proxy on this computer everyone comes from the same address and shares one count. With `rateLimiting.preferRealIpHeader` set to `true`, the count also uses the original address the proxy gives in `X-Real-IP` or `X-Forwarded-For`; turn it on only when the proxy sets these headers.
