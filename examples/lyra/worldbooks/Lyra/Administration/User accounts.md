---
strategy:
  type: selective
---
Purpose: user accounts: turning them on, the default user, the login page, each user's folder, what is shared, what only admins can do, the account and admin panels, lost passwords, sessions, SSO, rate limits, exposing a server with accounts

Several people can share one myTavern with user accounts: each signs in to an account of their own and has their own character cards, chats, settings and API keys, which the others cannot see. The user records, the login page, the account panel and the admin panel are SillyTavern's.

## Turning accounts on

Set "enableUserAccounts": true in config.json and restart myTavern (Administration/Configuration.md); the environment variable MYTAVERN_ACCOUNTS=1 does the same. While accounts are off, every request is the default user's, no account buttons show, and /login leads back to the home page. Turning accounts off again leaves every user's folder in place, but only the default user's data shows.

## The default user

The data folder always has the default user: handle default-user, name User, an admin, no password. Everything from before accounts were turned on is its data, in data/default-user/, and stays there. The default user cannot be deleted. Only it sees the read-only cards, worldbooks and presets of SillyTavern's folder (stDataDir); other users do not.

## The login page

With accounts on, someone not signed in is sent to /login. It shows a tile for each enabled user, with avatar, name and handle. A user without a password signs in on click; one with a password shows a password field, Login and Forgot password?. Errors show under the form: Incorrect credentials, User is disabled, Too many attempts. The page is in Chinese or English, after the browser's language or the one chosen in User Settings. With "enableDiscreetLogin": true, the page lists nobody and asks for the handle and password.

Opening the login page tries these sign-ins that ask nothing, in order: the only user, when there is just one and it has no password; the user a trusted proxy names (SSO, below); the user whose handle and password were typed in the browser's login prompt (perUserBasicAuth, below). Logout goes to /login?noauto=true, which skips them.

## Each user's folder

Each user has data/<handle>/, laid out as a SillyTavern user folder (Administration/Data and backups.md): characters, chats, group chats, groups, worlds, OpenAI Settings (presets), User Avatars, backgrounds, QuickReplies, themes, settings.json, secrets.json and script-secrets.json (API keys), extensions (its own third-party extensions), user (extensions' files, Data Bank files, generated images), vectors, backups, logs/generations, usage, generations, and the tools' scratch and storage. Connections, the selected preset, extension settings and usage statistics are each user's own.

A new user gets data/<handle>/ with what every new user gets: Lyra with her worldbook and preset, SillyTavern's default preset, the default settings and the ComfyUI workflows.

## What is shared

The extensions in data/_extensions (every user has them; a user's own extension of the same name wins), the server plugins in data/plugins, the model price table (model-pricing.json) with the cache rule source checks, and everything in config.json.

## What only admins can do

With accounts on, the server answers other users 403 for:

- the admin panel: creating, disabling, deleting, promoting and demoting users, and changing another user's name, avatar or password or downloading their backup;
- running commands and background commands (which also need allowShell), files outside the user's own scratch and storage folders, git, opening or adding folders for a chat, previews of ports and of folders other than the tools' own (Usage/Agent/Files and commands on this computer.md);
- Re-import from SillyTavern;
- installing extensions for all users, and updating or deleting shared ones (Extensions/Managing extensions.md);
- writing model prices (the price table, sync, billing defaults) and running or switching the cache rule source checks.

Other users also get empty paths where the server would name its folders. In their page: no Admin Panel button and no Re-import from SillyTavern; Open folder… and Add folder… in the Agent panel are off, saying folders and commands on this computer are for admins only; no Install for all users, and no update or delete buttons on shared extensions, which automatic updates skip; Context Manager's prices are read-only with a line saying only an admin may change them, and the cache rule checks cannot be run or switched. An AI tool that needs the machine gets the server's refusal as its result, saying this account may not do that.

## The account panel

With accounts on, the top of User Settings has Account, Admin Panel (admins only) and Logout. Account opens the account panel:

- Hi, <name>, with a pencil to change the display name.
- The avatar, with buttons to set a picture (used as it is, not cropped) or remove it; without one, the user's default persona's picture shows, else the default picture.
- The handle, role (Admin or User), creation time, and whether the account has a password.
- Change Password: asks the current password unless an admin changes it; an empty new password removes the password. The user's other sessions end.
- Download Backup: a zip of data/<handle>/, named <handle>-<yyyymmdd-hhmmss>.zip, without secrets.json, script-secrets.json and the key migration copies unless allowKeysExposure is on; refused when backups.allowFullDataBackup is false.
- Reset Settings: asks the password, replaces settings.json with the defaults, and the page reloads.
- Reset Everything: a six-digit code is printed on the server console; with the code (valid 5 minutes) and the password, the user's folder is wiped and given what a new user gets. There is no undo.

## The admin panel

Manage Users lists every user with avatar (set or remove), name, handle, role, status and creation time, with buttons to change the name, enable or disable, promote or demote, download a backup, change the password, and delete. Deleting asks to type the handle and can also wipe the user's folder; otherwise data/<handle>/ stays. A disabled user's pages, replies and background commands stop at once.

New User takes a display name, a handle (filled in from the name: lowercase letters, digits and dashes), a password and its confirmation; the password may be empty. The server refuses: disabling, demoting or deleting yourself; deleting the default user; an existing handle; the names of myTavern's own folders in the data folder (_cache, _storage, _extensions, _uploads, plugins, browser, library, workspace, extensions, vectors, backups, usage, generations, logs, scratch, storage); and the name of a folder already in the data folder that belongs to no user.

## Lost passwords

Forgot password? on the login page has the server print a six-digit recovery code on its console ("<name>, your password recovery code is: …"); the page takes the code (valid 5 minutes) and a new password, then signs in. An admin can set another user's password in the admin panel. When no admin can get in, stop myTavern and run npm run recover -- <handle> [password] in the myTavern folder: it sets that password, or removes the password when none is given, and enables the user if it was disabled. It does not change the user's role.

## Sessions

The session is a signed cookie; the key is data/cookie-secret.txt, made the first time accounts are on. sessionTimeout in config.json, in seconds: positive ends a session that long after its last renewal (each page load renews it, and an open page every 10 minutes); 0 ends it when the browser closes; negative, the default -1, means 400 days. A session also ends when the password is changed elsewhere or the user is disabled or deleted; open pages then go to the login page. Signing in as another user in another tab of the same browser reloads the other tabs. The browser keeps each user's last chat, startup list, pinned chats and cached pictures and cards apart.

## SSO and per-user basic auth

sso.autheliaAuth signs in the user named in a Remote-User header, sso.authentikAuth the one in X-Authentik-Username, matched to a handle in lower case; the user must exist and be enabled, and SSO never creates one. The headers count only on requests from sso.trustedProxies (IPs or CIDR, ["*"] for any; default ["::1", "127.0.0.1"]). The default trusts every program on this computer, a local tunnel client included, so turn SSO on only when the proxy that sets the header is the only way in and overwrites it.

perUserBasicAuth, with auth set and accounts on, makes the browser's login prompt take a user's handle and password instead of auth's, and signs in as that user. Users without a password cannot pass it.

## Rate limits

Per address, past the limit the server answers 429 with Retry-After; 0 means no limit:

| Setting | Default | Counts |
|---|---|---|
| rateLimiting.basicAuthMaxAttempts | 5 a minute | failed site password attempts |
| rateLimiting.accountsLoginMaxAttempts | 5 a minute | login attempts, cleared by a successful one |
| rateLimiting.accountsRecoverMaxAttempts | 5 per 5 minutes | recovery code requests and wrong codes |
| rateLimiting.accountsResetMaxAttempts | 5 per 5 minutes | wrong Reset Everything codes |

Requests through a tunnel or reverse proxy on this computer all come from one address and share one count; rateLimiting.preferRealIpHeader: true also counts by the X-Real-IP or X-Forwarded-For address the proxy gives.

## Exposing a server with accounts

With accounts on, a single user without a password is signed in automatically for anyone who opens the page, and with several users, a user without a password is entered with a click. myTavern decides whether others can reach it by host alone: the start-up check, where an enabled admin without a password stops the start (unless auth is set; users who are not admins only get a warning), runs only when host is not 127.0.0.1, localhost or ::1. A tunnel or reverse proxy on the same computer connects to 127.0.0.1, so its requests count as local and the check does not happen. Before exposing myTavern through a tunnel with accounts as the only protection, give every admin a password, or keep the site password auth (Administration/Remote access.md).
