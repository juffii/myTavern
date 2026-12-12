# User accounts

Several people can share one myTavern: with user accounts on, each person signs in to an account of their own and has their own character cards, chats, settings and API keys, which the others cannot see. The accounts' data format, the login page, the account panel and the admin panel are SillyTavern's. This page explains how to turn accounts on, whom the existing data belongs to, the login page and the two panels, what each user has, what is shared, what only admins can do, what to do about a forgotten password, and sessions, sign-in through a proxy and the limits on attempts. What opening an instance to people you do not know needs is here too: open registration, signing in with GitHub or Discord, storage quotas, and the limit on private addresses when the server reaches the network for users.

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

When an admin has turned on open registration or a provider in **Sign-in & limits**, the user tiles are followed by **Sign in with GitHub** and **Sign in with Discord** buttons and a **No account yet? Create one** link; see [Open registration](#open-registration) and [Signing in with GitHub or Discord](#signing-in-with-github-or-discord).

**Logout** in **User Settings** takes the page to `/login?noauto=true`. With `noauto`, none of the automatic sign-ins below happens, so you can sign in as another user.

### Automatic sign-in

When someone who is not signed in opens the login page, myTavern tries these ways in, which ask for nothing, in this order:

1. When the data folder has only one user and it has no password, it signs in as that user. An account a provider sign-in created that has no password yet does not count; see [Accounts without a password](#accounts-without-a-password).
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
- Below are the handle, the role (Admin or User), the creation time, whether the account has a password, and how much storage it uses; with a quota, the quota is shown too, see [Storage quotas](#storage-quotas).
- **Sign-in**: when an admin has turned on GitHub or Discord sign-in, or the account is already linked to one, each is listed with whether it is linked, next to a **Link** or **Unlink** button; see [Linking and unlinking](#linking-and-unlinking).
- **Change Password** asks for the current password, except from an admin; leaving the new password empty removes the password. After a password change, the user's sessions on other devices and browsers end.
- **Download Backup** downloads a zip archive of `data/<handle>/`, named `<handle>-yyyymmdd-hhmmss.zip`. The archive leaves out the API keys (`secrets.json`, `script-secrets.json` and the copies kept when keys were migrated) unless `allowKeysExposure` is on in `config.json`. With `backups.allowFullDataBackup` set to `false`, the download is refused.
- **Reset Settings** asks for the password, then replaces `settings.json` with the default settings and reloads the page. Character cards, chats and the rest of the data are left alone.
- **Reset Everything**: the server prints a six-digit reset code in its startup window; once the code and the password are entered in the panel, the user's whole folder is wiped and given what every new user gets. The code is valid for 5 minutes. This cannot be undone, so download a backup first.

When the account has no password, leave the password fields empty.

## The admin panel

**Admin Panel** has three pages.

**Manage Users** lists every user with its avatar, name, handle, role, status, creation time and storage used (with the quota, when it has one), and **Signs in with:** for users linked to GitHub or Discord. An account that can only sign in through a provider has an ID badge icon before its name instead of a lock. The avatar can be set and removed, and the buttons next to it change the name, enable or disable the user, promote it to admin or demote it to user, download its backup, change its password, set its storage quota, and delete it. Deleting asks you to type the user's handle to confirm, and can also delete the user's data folder; without that, the user record is deleted and `data/<handle>/` stays where it is. When a user is disabled, its open pages, the replies being generated for it and its background commands stop at once, and it can no longer sign in.

**New User** takes a display name, a user handle, a password and its confirmation. The handle is filled in from the name, with lowercase letters, digits and dashes only, and can be changed. The password can be left empty. On creation, myTavern makes `data/<handle>/` with what every new user gets.

The server refuses:

- disabling, demoting or deleting yourself;
- deleting the default user;
- a handle an existing user has;
- as a handle, a name myTavern itself uses in the data folder: `_cache`, `_storage`, `_extensions`, `_uploads`, `plugins`, `browser`, `library`, `workspace`, `extensions`, `vectors`, `backups`, `usage`, `generations`, `logs`, `scratch`, `storage`;
- as a handle, the name of a folder that is already in the data folder and belongs to no user.

**Sign-in & limits** sets open registration, storage quotas and provider sign-in; see the next section.

## Sign-in & limits

The **Sign-in & limits** page of the admin panel sets the following. They are kept with the user records in the data folder's `_storage`, not in `config.json`: whoever runs a hosted instance has the admin panel, but cannot always change files on the server. A change takes effect from the next request, without a restart.

| Setting | Default | Meaning |
|---|---|---|
| Anyone may create an account on the login page | off | The login page shows **No account yet? Create one**; see [Open registration](#open-registration) |
| Accounts one address may create per hour | `3` | How many accounts one address may register in an hour; `0` means no limit |
| Shortest password for a new account | `8` | The fewest characters a password needs at registration. Users an admin creates in **New User** are not held to it |
| Quota of users who are not admins | `0` | In MB; `0` means no limit. See [Storage quotas](#storage-quotas) |
| Sign in with GitHub, Sign in with Discord | off | The login page shows this button, and accounts can link to it in the account panel |
| Client ID, Client secret | empty | The two values you get after creating an app at GitHub or Discord. The button only shows when both are filled in |
| Create an account at the first sign-in | off | On: a provider account no user is linked to makes a new user the first time it signs in. Off: only accounts already linked can sign in this way |
| Allowed server IDs (Discord only) | empty | A user must be a member of one of these Discord servers to sign in; empty means any Discord user |
| Required role IDs in that server (Discord only) | empty | When filled in, the user must also have one of these roles in that server; empty means any member |

A client secret is never sent back to the page once saved; its field only says **Saved. Type a new one to replace it.**, and saving with the field empty keeps the old value. Under each provider is the callback URL to register there; see [The callback URL](#the-callback-url).

## Open registration

With **Anyone may create an account on the login page** on, the login page shows **No account yet? Create one**. Clicking it shows a form for the display name, the user handle, the password and its confirmation. The handle is filled in from the display name by the server's rule (lowercase letters, digits and dashes, the same rule as in the admin panel) and can be changed; it names the account's folder and cannot be changed later. The password needs at least the shortest length set. Once the account is created, you are signed in to it. Registration asks for no email address.

The server checks a handle at registration as it does when an admin creates a user: it cannot be an existing user's, a name myTavern itself uses in the data folder, or the name of a folder already in the data folder that belongs to no user. A registered user is enabled, is not an admin, and has the default quota of users who are not admins.

How many accounts one address may register in an hour is set by **Accounts one address may create per hour**, counting accounts actually created; past it, the login page says **Too many accounts were created from this address. Try again later.** Through a tunnel or reverse proxy on this computer everyone comes from the same address and shares this count; `rateLimiting.preferRealIpHeader` works as in [Limits on attempts](#limits-on-attempts).

Admins can still create users directly in **New User**.

## Signing in with GitHub or Discord

Users can sign in to myTavern with their own GitHub or Discord account. The admin first creates an app at GitHub or Discord, fills its client ID and client secret into **Sign-in & limits**, and turns on the matching **Sign in with …**.

### Creating an app at GitHub

1. At GitHub, open **Settings → Developer settings → OAuth Apps** and click **New OAuth App**.
2. Fill in **Application name** and **Homepage URL** as suits you, and in **Authorization callback URL** the callback URL shown under GitHub in **Sign-in & limits**.
3. Once it is created, copy the **Client ID** on the page into myTavern; click **Generate a new client secret** and copy the value into Client secret.

myTavern asks for no scopes and reads only the GitHub account's public profile: the user ID, the user name and the display name.

### Creating an app at Discord

1. In the Discord Developer Portal, create a new **Application** and open its **OAuth2** page.
2. Copy the **Client ID**; click **Reset Secret** and copy the **Client Secret** it gives.
3. Under **Redirects**, add the callback URL shown under Discord in **Sign-in & limits**, and save.

myTavern asks for the `identify` scope, which reads the user ID, the user name and the display name; with allowed servers filled in it also asks for `guilds.members.read`, used only to ask whether the user is a member of those servers and which roles they have there. It does not see the other servers the user is in.

Server and role IDs can only be copied after turning on Developer Mode in Discord (User Settings → Advanced → Developer Mode): right-click a server's icon and choose **Copy Server ID**; in a server's settings under **Roles**, right-click a role and choose **Copy Role ID**. Separate several IDs with commas or spaces. With only servers filled in, a member of any of them can sign in; with roles too, the user must also have one of those roles in that server. The check is made again at every sign-in.

### The callback URL

The callback URL is where the provider sends the user back to myTavern, as `https://<your domain>/api/users/oauth/callback/github`, with `discord` as the last part for Discord. **Sign-in & limits** shows it built from the address you opened the admin panel at, so open the admin panel at the address others use to reach myTavern before copying it to GitHub or Discord. When the registered URL and the real one differ, the provider refuses the sign-in.

myTavern builds the callback URL from the request. Behind a reverse proxy, the proxy needs to pass on the original `Host`, or set `X-Forwarded-Host`, and set `X-Forwarded-Proto` when it serves HTTPS; otherwise the URL built is the internal one.

### Signing in and new accounts

When a user clicks **Sign in with GitHub** on the login page, the browser goes to GitHub's authorization page, and once the user agrees, back to myTavern. Then:

- When a user is linked to this GitHub account, it signs in as that user. A disabled user cannot sign in.
- When no user is linked to it and **Create an account at the first sign-in** is on, myTavern creates a new user and signs in as it. The handle is made from the GitHub user name by the rule above, with `-2`, `-3` and so on added when it is taken; the display name is the GitHub display name, or the user name when there is none. The new user is enabled, is not an admin, and has the default quota.
- Otherwise it goes back to the login page, which says that no account here is linked to that account.

Discord works the same way; when the server and role check fails, the login page says that the Discord account is not in a server, or does not have a role, that the site admits.

The sign-in has to be finished in the same browser within 10 minutes. When something goes wrong, the login page says so in one sentence, such as that the sign-in was cancelled, took too long or was started in another browser, or that signing in with the provider failed; the provider's own error is written only to the server's startup window.

### Linking and unlinking

A signed-in user clicks **Link GitHub** under **Sign-in** in the account panel, agrees at GitHub and comes back to myTavern, where the page says the account is linked; from then on that GitHub account signs in to their account. A provider account can be linked to only one user: when it is already linked to another user, linking is refused. **Unlink** removes the link.

### Accounts without a password

An account made by a provider sign-in has no password, but unlike a SillyTavern user without a password, it is not open to anyone:

- the login page lists it as an account with a password, and clicking it asks for one, yet no password, an empty one included, signs in;
- when it is the only user in the data folder, opening the login page does not sign in as it;
- the start-up check does not count it as an admin without a password.

Such an account can only be entered through the provider it is linked to. After a password is set in the account panel, it becomes an ordinary account that can also sign in with the password, and keeps its link. An account without a password that is linked to only one provider cannot unlink it; set a password first.

## Storage quotas

A storage quota limits how much disk space each user may use.

- **Usage** is the size of all the files in the user's folder `data/<handle>/`, including character cards, chats, automatic backups, logs, the usage record, Vector Storage indexes, their own extensions and the AI tools' folders. 1 MB is 1024 × 1024 bytes. The account panel and the user's row in the admin panel show the usage and quota.
- **The quota**: users who are not admins have the default quota in **Sign-in & limits**, which holds for every user who is not an admin and has no quota of their own, and changing it takes effect for them at once. In **Manage Users**, the drive button in a user's row sets a quota of their own: a number of MB, `0` for no limit, or empty to go back to the default. Admins have no quota unless one is set on them.

When usage reaches or passes the quota, the server refuses the following requests, which add data, with 413, and the page shows one notice, **Storage quota exceeded: … of … MB used**:

- creating, importing and saving character cards, worldbooks, presets, chats (group chats included), groups, themes, quick reply sets and ComfyUI workflows;
- uploading persona avatars, backgrounds, files and images (Data Bank attachments and files extensions save included), and sprites;
- installing an extension of their own, and re-importing from SillyTavern;
- Vector Storage writing to an index;
- the AI tools writing and copying files and making folders;
- generating replies and images. These are refused before the model is asked, so a reply that could not be saved is not paid for.

Browsing and reading, deleting, renaming, saving settings and API keys, signing out, changing the password and downloading a backup are not affected. Changing a chat counts as saving it, so even deleting a few messages from it is refused; to free space, delete a whole chat, character card or file. The next save after a delete measures the usage again.

The server does not walk the folder for every request: it measures once when first needed, and again at most every 5 minutes while far from the quota; once the usage plus the requests received since come near 90% of the quota, at most every 15 seconds, and at the quota, every second. So usage can pass the quota for a short while, by what the last few requests wrote and what the server itself writes before the next measurement, such as replies generated in the background. After an extension is installed, the usage is measured at once, and when it is over the quota, the extension just installed is deleted.

## Private addresses

The server reaches the network on users' behalf: the models' addresses and reverse proxies, model lists, image generation back ends, Vector Storage's embedding APIs, search, importing character cards by URL, and installing extensions from Git. So that a page or a setting cannot use the server to reach services on this computer or the local network, the server can refuse to connect to private addresses:

- this computer: `127.0.0.0/8` and `::1`, and `0.0.0.0/8` and `::`, which also lead to this computer;
- the local network: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`, and `100.64.0.0/10` (the range Tailscale and others use);
- link-local: `169.254.0.0/16` and `fe80::/10`.

An IPv4 address written inside IPv6 (such as `::ffff:127.0.0.1`) is judged by its IPv4 address, and so are IP addresses written in decimal, hexadecimal and other forms. The check is made when the connection is made: the server resolves the name, checks every address it gets, and connects to the address it checked; every address a redirect leads to is checked the same way. So a name that resolves to a private address and a URL that redirects to one are both refused, with the error `Blocked request to private IP address: …`.

The check is controlled by `privateAddressWhitelist` in `config.json`; the keys are in [Configuration (config.json)](/en/admin/configuration#private-addresses). With `enabled` on, every request of the server is checked, and the addresses in `allowedRanges` (by default only this computer) are let through.

With user accounts on, the requests of users who are not admins are checked whether `enabled` is on or not: with `enabled` off no private address is allowed; with it on, the addresses in `allowedRanges` are. Admins' requests and the server's own follow `enabled` alone. So on a server without `enabled`, users who are not admins cannot use models, image generation or embedding services running on this computer or the local network; to let them, turn on `enabled` and add the addresses of those services to `allowedRanges`.

When an extension is installed or updated from Git, Git makes the connection itself. For users who are not admins, the server checks the repository address first, accepts only `http` and `https` addresses, and makes Git connect only to the address it checked and follow no redirects.

Two more places do not depend on accounts: when an extension has the server open a search result page through `/api/search/visit`, the request is checked for everyone, visiting no private address with `enabled` off and only those in `allowedRanges` with it on; and an admin's preview of a port on this computer is not checked.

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

When opening to people you do not know, also decide these:

- How people get an account: an admin creates each one, [open registration](#open-registration), or [signing in with GitHub or Discord](#signing-in-with-github-or-discord), perhaps only for the members of a Discord server.
- How much disk each person may use: set the default quota of users who are not admins in **Sign-in & limits**; see [Storage quotas](#storage-quotas).
- Whether the server may reach this computer and the local network for users: users who are not admins cannot by default, see [Private addresses](#private-addresses); admins follow `privateAddressWhitelist`.
- Do not make other users admins: admins can install extensions that run for everyone and change what is shared, have no quota, and are not held to the private-address rule above for users who are not admins.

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

With open registration, how many accounts one address may create in an hour is set in **Sign-in & limits**; see [Open registration](#open-registration).
