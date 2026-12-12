---
strategy:
  type: selective
---
Purpose: user accounts: turning them on, the default user, the login page, each user's folder, what is shared, what only admins can do, the account and admin panels, Sign-in & limits, open registration, GitHub and Discord sign-in, storage quotas, private addresses, lost passwords, sessions, SSO, rate limits, exposing a server with accounts

Several people can share one myTavern with user accounts: each signs in to an account of their own and has their own character cards, chats, settings and API keys, which the others cannot see. The user records, the login page, the account panel and the admin panel are SillyTavern's.

## Turning accounts on

Set "enableUserAccounts": true in config.json and restart myTavern (Administration/Configuration.md); the environment variable MYTAVERN_ACCOUNTS=1 does the same. While accounts are off, every request is the default user's, no account buttons show, and /login leads back to the home page. Turning accounts off again leaves every user's folder in place, but only the default user's data shows.

## The default user

The data folder always has the default user: handle default-user, name User, an admin, no password. Everything from before accounts were turned on is its data, in data/default-user/, and stays there. The default user cannot be deleted. Only it sees the read-only cards, worldbooks and presets of SillyTavern's folder (stDataDir); other users do not.

## The login page

With accounts on, someone not signed in is sent to /login. It shows a tile for each enabled user, with avatar, name and handle. A user without a password signs in on click; one with a password shows a password field, Login and Forgot password?. Errors show under the form: Incorrect credentials, User is disabled, Too many attempts. The page is in Chinese or English, after the browser's language or the one chosen in User Settings. With "enableDiscreetLogin": true, the page lists nobody and asks for the handle and password. When an admin turned them on in Sign-in & limits, Sign in with GitHub / Sign in with Discord buttons and a No account yet? Create one link show under the tiles.

Opening the login page tries these sign-ins that ask nothing, in order: the only user, when there is just one and it has no password (a provider-made account without a password does not count); the user a trusted proxy names (SSO, below); the user whose handle and password were typed in the browser's login prompt (perUserBasicAuth, below). Logout goes to /login?noauto=true, which skips them.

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
- The handle, role (Admin or User), creation time, whether the account has a password, and the storage used, with the quota when there is one.
- Sign-in: when GitHub or Discord sign-in is on, or the account is linked, each provider with Link or Unlink.
- Change Password: asks the current password unless an admin changes it; an empty new password removes the password. The user's other sessions end.
- Download Backup: a zip of data/<handle>/, named <handle>-<yyyymmdd-hhmmss>.zip, without secrets.json, script-secrets.json and the key migration copies unless allowKeysExposure is on; refused when backups.allowFullDataBackup is false.
- Reset Settings: asks the password, replaces settings.json with the defaults, and the page reloads.
- Reset Everything: a six-digit code is printed on the server console; with the code (valid 5 minutes) and the password, the user's folder is wiped and given what a new user gets. There is no undo.

## The admin panel

Manage Users lists every user with avatar (set or remove), name, handle, role, status, creation time, storage used (and quota), and Signs in with: for linked providers; an account that only signs in through a provider has an ID badge icon instead of a lock. Buttons change the name, enable or disable, promote or demote, download a backup, change the password, set the storage quota (drive icon), and delete. Deleting asks to type the handle and can also wipe the user's folder; otherwise data/<handle>/ stays. A disabled user's pages, replies and background commands stop at once.

New User takes a display name, a handle (filled in from the name: lowercase letters, digits and dashes), a password and its confirmation; the password may be empty. The server refuses: disabling, demoting or deleting yourself; deleting the default user; an existing handle; the names of myTavern's own folders in the data folder (_cache, _storage, _extensions, _uploads, plugins, browser, library, workspace, extensions, vectors, backups, usage, generations, logs, scratch, storage); and the name of a folder already in the data folder that belongs to no user.

The third page is Sign-in & limits, below.

## Sign-in & limits

An admin-only page of the admin panel. The settings are kept with the user records in data/_storage, not in config.json, and apply from the next request without a restart. A client secret is never sent back: its field says it is saved, and saving it empty keeps it.

| Setting | Default | Meaning |
|---|---|---|
| Anyone may create an account on the login page | off | open registration, below |
| Accounts one address may create per hour | 3 | successful registrations per address per hour; 0 no limit |
| Shortest password for a new account | 8 | registration only; admins' New User is not held to it |
| Quota of users who are not admins | 0 | MB; 0 no limit |
| Sign in with GitHub / Discord | off | the login button and linking; shows only with both client ID and secret |
| Client ID, Client secret | empty | from the provider's app |
| Create an account at the first sign-in | off | off: only provider accounts already linked to a user sign in |
| Allowed server IDs (Discord) | empty | the user must be in one of these servers; empty any Discord user |
| Required role IDs in that server (Discord) | empty | and have one of these roles there; empty any member |

Each provider also shows its callback URL, built from the address the admin panel is open at.

## Open registration

No account yet? Create one asks for a display name, a handle (filled in live from the name by the server's rule, editable, cannot change later), a password (at least the shortest length) and its confirmation, then signs in. No email. Handles are refused as in New User. The new user is enabled, not an admin, with the default quota. Past the hourly count per address the page says "Too many accounts were created from this address. Try again later." (429); behind a local tunnel everyone shares one address unless rateLimiting.preferRealIpHeader is on. Admins can still create users.

## GitHub and Discord sign-in

GitHub: Settings → Developer settings → OAuth Apps → New OAuth App; Authorization callback URL is the one shown in Sign-in & limits; copy the Client ID and generate a client secret. No scopes are asked; the public profile gives ID, login and name.

Discord: Developer Portal → Application → OAuth2: copy the Client ID, Reset Secret for the Client Secret, add the callback URL under Redirects. Scope identify, plus guilds.members.read when allowed servers are set (only to check membership and roles in those servers, checked at every sign-in). Server and role IDs are copied with Developer Mode on (User Settings → Advanced); separate several with commas or spaces.

The callback URL is https://<host>/api/users/oauth/callback/github (or /discord). It must match the one registered at the provider, so open the admin panel at the public address before copying it. Behind a reverse proxy, pass Host (or X-Forwarded-Host) and X-Forwarded-Proto.

Sign-in: a provider account linked to a user signs in as it (not when disabled). Unlinked, with Create an account at the first sign-in on, a new user is made: handle from the provider login (-2, -3… when taken), display name from the provider, enabled, not an admin, default quota. Otherwise the login page says no account here is linked to it. The flow must finish within 10 minutes in the same browser; failures show one sentence on the login page, the provider's error only on the server console.

Linking: Link GitHub under Sign-in in the account panel; a provider account links to one user only (linking one already linked elsewhere is refused). Unlink removes it.

Provider-made accounts have no password but are not open: the login page lists them as having a password and no password (empty included) signs in; they are not auto-signed-in as the only user; the start-up check does not count them as admins without a password. Setting a password makes an ordinary account that keeps its links. Such an account cannot unlink its only provider before a password is set.

## Storage quotas

Usage is the size of data/<handle>/ (everything in it: cards, chats, backups, logs, vectors, own extensions, tools' folders). Users who are not admins have the default quota unless their own is set in their row (a number of MB, 0 no limit, empty back to the default); admins have none unless one is set on them. At or over quota the server answers 413 "Storage quota exceeded: X of Y MB used" (one notice in the page) to requests that add data: creating, importing or saving cards, worldbooks, presets, chats and group chats, groups, themes, quick reply sets, ComfyUI workflows; uploads (persona avatars, backgrounds, files and images including Data Bank and extensions' files, sprites); installing own extensions; Re-import from SillyTavern; vector inserts; the file tools' write, copy and mkdir; and generation of replies and images, refused before the model is called. Reading, deleting, renaming, settings and API key saves, sign-out, password changes and backup downloads stay allowed. Editing a chat is saving it, so even deleting messages inside a chat is refused; delete whole chats, cards or files to free space.

The folder is measured when first needed, then at most every 5 minutes far from the quota, every 15 seconds past 90% (usage plus what came in since), every second at it. Usage can pass the quota briefly by what the last requests wrote and what the server writes itself (background replies). An extension install is measured at once and removed if over.

## Private addresses

Private addresses: 127.0.0.0/8, ::1, 0.0.0.0/8, ::, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7, 100.64.0.0/10, 169.254.0.0/16, fe80::/10; IPv4 inside IPv6 and decimal/hex forms are judged as IPv4. The check is made at connect time on every resolved address and every redirect hop, so names resolving to private addresses and redirects to them are refused ("Blocked request to private IP address: …").

privateAddressWhitelist in config.json (Administration/Configuration.md): with enabled on, all server requests are checked and allowedRanges (default loopback) let through. With accounts on, requests of users who are not admins are always checked: enabled off allows no private address, enabled on allows allowedRanges. Admins and the server itself follow enabled only. So for other users to use a local model, ComfyUI or embeddings on this computer or LAN, turn enabled on and add those addresses to allowedRanges.

Checked: model base URLs and reverse proxies, model lists, image generation, vector embeddings, search providers with user-set hosts, import by URL, and Git extension installs (for users who are not admins: http/https only, Git pinned to the checked address, no redirects). /api/search/visit is checked for everyone. An admin's port preview is not.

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

With accounts on, a single user without a password is signed in automatically for anyone who opens the page, and with several users, a user without a password is entered with a click. myTavern decides whether others can reach it by host alone: the start-up check, where an enabled admin without a password stops the start (unless auth is set; users who are not admins only get a warning), runs only when host is not 127.0.0.1, localhost or ::1. A tunnel or reverse proxy on the same computer connects to 127.0.0.1, so its requests count as local and the check does not happen. Before exposing myTavern through a tunnel with accounts as the only protection, give every admin a password, or keep the site password auth (Administration/Remote access.md). For people you do not know, also choose how accounts are made (admin, open registration, providers, Discord server only), set a default quota, keep other users non-admins, and leave private addresses closed to them unless they should use local services.
