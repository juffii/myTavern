# Configuration (config.json)

`config.json` is the configuration file of myTavern's server. It decides the address and port the server listens on, the access password and user accounts, where data is kept, whether AI tools may run commands on this computer, and so on. This page lists every key with its default and meaning, and the environment variables that override them. The options of the interface are not in this file; they are saved with the settings in the data folder, see [Settings](/en/usage/settings).

## Where the file is and when it is read

`config.json` is in the myTavern folder, next to `Start.bat`. The server creates it on the first start and writes the default value of every key; after that the server never rewrites it, and only you edit it.

The server reads the file once, when it starts, so restart myTavern after a change for it to take effect.

The file is standard JSON: no comments, no comma after the last item, and Windows paths with forward slashes (`D:/SillyTavern`) or doubled backslashes. A key you leave out takes its default. If the file is not valid JSON, the server prints `[config] config.json is not valid JSON, using defaults` in the startup window and runs with every default, so the port, password and anything else you set do not apply. After editing, check the startup window for that line.

## All keys

| Key | Default | Meaning |
|---|---|---|
| `port` | `8100` | The port the server listens on |
| `host` | `"127.0.0.1"` | The address the server listens on. By default only this computer can reach it; `"0.0.0.0"` lets other devices reach it too, and then `auth` is required, or user accounts with a password for every admin |
| `auth` | not set | The access password, as `{ "username": "...", "password": "..." }`. With it, the whole interface and every endpoint ask for the user name and password through the browser first |
| `stDataDir` | auto-detected | SillyTavern's user data folder, such as `D:/SillyTavern/data/default-user`. Its character cards, worldbooks and presets show in myTavern read-only |
| `dataDir` | `"data"` | The folder myTavern keeps its own data in. A relative path starts from the myTavern folder; an absolute path works too |
| `logGenerations` | `"summary"` | How detailed the generation log is: `"summary"`, `"full"` or `"off"` |
| `allowShell` | `false` | Whether AI tools may run commands on this computer and read and write files anywhere |
| `shellPath` | not set | The path of the shell commands run in. When not set it is bash (Git Bash on Windows); if none is found, PowerShell on Windows and sh elsewhere |
| `allowKeysExposure` | `false` | Whether saved API keys can be viewed and copied in full in the page |
| `enableServerPlugins` | `false` | Whether to load the SillyTavern server plugins in `plugins` under the data folder |
| `enableServerPluginsAutoUpdate` | `true` | Whether to update Git-cloned server plugins with Git before loading them |
| `performance.lazyLoadCharacters` | `false` | Whether the character list loads only the fields the list needs, reading a card in full when it is opened |
| `browserLaunch.enabled` | `true` | Whether a server started with `Start.bat` or `start.sh` opens the browser once it is ready |
| `browserLaunch.browser` | `"default"` | The browser to open: `default` (the system's default browser), `firefox`, `chrome`, `edge` or `brave` |
| `browserLaunch.hostname` | `"auto"` | The host name in the address that is opened. `auto` is the address the server listens on, `127.0.0.1` when it listens on all addresses |
| `browserLaunch.port` | `-1` | The port in the address that is opened. `-1` is the server's own port |
| `performance.requestCompression.enabled` | `false` | Whether the page compresses its settings with gzip before sending them to the server to be saved |
| `performance.requestCompression.minPayloadSize` | `"256kb"` | Content smaller than this is not compressed |
| `performance.requestCompression.maxPayloadSize` | `"8mb"` | Content larger than this is not compressed |
| `performance.requestCompression.timeout` | `4000` | The longest the compression may take, in milliseconds; after that the content is sent as it is |
| `extensions.cacheSeconds` | `600` | How many seconds a browser keeps the files of third-party extensions without asking the server about them; `0` makes it ask at every page load |
| `extensions.autoUpdate` | `true` | Whether the first page load after the SillyTavern version myTavern follows changes updates the third-party extensions that ask for automatic updates with Git before loading them |
| `enableUserAccounts` | `false` | Whether user accounts are on: each person signs in to an account of their own, with its data in `data/<handle>/` |
| `enableDiscreetLogin` | `false` | Whether the login page lists no users and asks for the handle and password instead |
| `sessionTimeout` | `-1` | How long a sign-in session lasts, in seconds. A positive number ends it that many seconds after it was last renewed; `0` ends it when the browser closes; a negative number means 400 days |
| `perUserBasicAuth` | `false` | Whether the browser's login prompt takes a user's handle and password instead. Needs `auth` and accounts on |
| `sso.autheliaAuth` | `false` | Whether to sign in the user named in the `Remote-User` header sent by a trusted proxy |
| `sso.authentikAuth` | `false` | Whether to sign in the user named in the `X-Authentik-Username` header sent by a trusted proxy |
| `sso.trustedProxies` | `["::1", "127.0.0.1"]` | The two headers above are used only on requests from these addresses (IPs or CIDR ranges); `["*"]` means any address |
| `rateLimiting.preferRealIpHeader` | `false` | Whether the limits on attempts also count by the original address a proxy gives in `X-Real-IP` or `X-Forwarded-For` |
| `rateLimiting.basicAuthMaxAttempts` | `5` | Failed site password attempts allowed per address per minute; `0` means no limit |
| `rateLimiting.accountsLoginMaxAttempts` | `5` | Sign-in attempts allowed per address per minute; `0` means no limit |
| `rateLimiting.accountsRecoverMaxAttempts` | `5` | Password recovery attempts allowed per address per 5 minutes; `0` means no limit |
| `rateLimiting.accountsResetMaxAttempts` | `5` | Wrong **Reset Everything** codes allowed per address per 5 minutes; `0` means no limit |
| `backups.allowFullDataBackup` | `true` | Whether a backup of a user's whole folder can be downloaded from the account panel and the admin panel |
| `privateAddressWhitelist.enabled` | `false` | Whether the server refuses to connect to private addresses (other than those in `allowedRanges`) when it reaches the network for the page. With user accounts on, the requests of users who are not admins are checked whatever this says |
| `privateAddressWhitelist.allowUnresolvedHosts` | `false` | Whether a name that resolves to no address is let through by the check |
| `privateAddressWhitelist.log.blockedRequests` | `true` | Whether refused requests are written to the startup window |
| `privateAddressWhitelist.log.allowedRequests` | `false` | Whether requests to private addresses let through because they are in `allowedRanges` are written to the startup window |
| `privateAddressWhitelist.allowedRanges` | `["127.0.0.0/8", "::1/128"]` | Private addresses the check lets through, as IP addresses or CIDR ranges |
| `whitelistImportDomains` | `["localhost", "cdn.discordapp.com", "files.catbox.moe", "raw.githubusercontent.com"]` | The only sites extensions may download assets from (music, sounds, models) through `/api/assets/download` |
| `enableCorsProxy` | `false` | Whether `/proxy/<address>` is on: extensions in the page read sites through it that do not allow requests from other sites. It takes requests from myTavern's own pages only; with user accounts on, the requests a user who is not an admin sends through it pass the private address check as well |
| `sync.allowPrivateAddressesForUsers` | `false` | With accounts on, whether users who are not admins may sync with private and local addresses |

## Address, port and password

`host` and `port` decide where myTavern can be opened from. The default `127.0.0.1` accepts connections from this computer only. To use it from a phone or another computer, change `host` to `"0.0.0.0"` and set `auth` as well, or turn on user accounts. When `host` is not `127.0.0.1`, `localhost` or `::1` and `auth` is not set, the server refuses to start in either of two cases and says why in the window: accounts are off; or accounts are on, but an enabled admin has no password.

`auth` only applies when `password` is not empty. It applies to local access too: once set, opening the page on this computer also asks for the password. The full procedure and security advice are in [Remote access](/en/admin/remote-access).

`Start.bat` always opens `http://127.0.0.1:8100`; after changing the port, type the new address into the browser yourself.

## SillyTavern folder and data folder

How `stDataDir` is detected, how to set it and what it does are described in [Using SillyTavern data](/en/guide/sillytavern-data). Without SillyTavern it is an empty string and needs no attention.

`dataDir` rarely needs changing. To keep the data on another disk, stop the server, move the existing `data` folder to the new place, then change `dataDir` to the new path. What the data folder holds is described in [Data and backups](/en/admin/data-and-backups).

## User accounts

With `enableUserAccounts` on, each person signs in to an account of their own, with their own character cards, chats, settings and API keys; the existing data belongs to the default user, `default-user`. The login page, sessions, sign-in through a proxy (`sso`, `perUserBasicAuth`), the limits on attempts (`rateLimiting`) and backup downloads (`backups`) are described in full in [User accounts](/en/admin/accounts).

## Private addresses

The server reaches the network for the page: the models' addresses and reverse proxies, model lists, image generation, Vector Storage's embedding APIs, search, importing by URL, installing extensions from Git and more. With `privateAddressWhitelist.enabled` on, these requests cannot connect to private addresses on this computer or the local network, except those listed in `allowedRanges`. The check is made when the connection is made: the name is resolved, every address is checked, and the connection goes to the address checked; an address a redirect leads to is checked the same way. A refused request gets `Blocked request to private IP address: …`; with `allowUnresolvedHosts` off, a name that resolves to no address is refused too.

When `host` is not an address of this computer (such as `0.0.0.0`) and this key is off, the startup window shows a warning.

With user accounts on, the requests of users who are not admins are always checked: with this key off no private address is allowed, with it on the addresses in `allowedRanges` are. So to let other users use services running on this computer or the local network, such as a local model or ComfyUI, turn this key on and add those services' addresses to `allowedRanges`:

```json
{
  "privateAddressWhitelist": {
    "enabled": true,
    "allowedRanges": ["127.0.0.0/8", "::1/128", "192.168.1.20"]
  }
}
```

Which addresses count as private and which requests are checked is described in [User accounts](/en/admin/accounts#private-addresses).

## Backup and sync

With accounts on, a user who is not an admin can sync only with a myTavern or a bucket on a public address, not with private or local addresses (`127.0.0.1`, `192.168.*`, `10.*` and so on), so that nobody reaches into the server's own network through a sync. With `sync.allowPrivateAddressesForUsers` set to `true`, every user may sync with such addresses, such as several myTavern servers on one local network:

```json
{
  "sync": { "allowPrivateAddressesForUsers": true }
}
```

Admins are not limited by this, and neither is anyone while accounts are off. Syncing is described in full in [Backup and sync](/en/admin/sync).

## Generation log

`logGenerations` controls what is recorded for each request to the model:

- `"summary"`: the startup window shows one line per request and one per result, with the source, model, time taken and token usage; the full prompt and response go to `logs/generations` in the user folder, one text file per request, of which the newest 200 are kept.
- `"full"`: in addition, the full prompt and response are shown in the startup window.
- `"off"`: nothing is shown and no files are written.

These files are the most direct way to see what the model actually received. They contain the whole chat, so do not hand them out carelessly.

## Letting AI tools run commands

`allowShell` is off by default. While it is off, the only files on this computer that AI tools can read and write directly are in the two folders myTavern keeps for tools (`scratch` and `storage` in the user folder). Turning it on is what lets tools run commands on this computer, read and write files elsewhere, open a chat on a folder, and preview other folders and pages on local ports. With user accounts on, this is open to admins only; other users keep to their own `scratch` and `storage`.

It is off by default because any script running in the page, a character card's own scripts included, can send requests to the server just as the interface does, and the server cannot tell them apart. With it on, the page still asks for your consent before a tool runs a command, unless you set the permission mode to bypass. Turn it on only with this in mind; see [Files and commands](/en/agent/files-and-commands) and [Permissions](/en/agent/permissions).

`shellPath` names another shell. A file name containing `powershell` or `pwsh` is called the PowerShell way, anything else the bash way.

## Keys, plugins and character loading

While `allowKeysExposure` is off, the page shows only the last three characters of a key, copying a key under **Manage API keys** fails, and scripts cannot read keys in full. Turning it on lifts all of these. Keep it off unless you really need to get a key back.

With `enableServerPlugins` on, the server loads every plugin in `plugins` under the data folder when it starts. A server plugin is arbitrary Node.js code that runs with the rights of the myTavern server, so use only plugins from sources you trust; see [Server plugins](/en/extensions/server-plugins).

`extensions.autoUpdate` works like SillyTavern's key of the same name. SillyTavern updates extensions on the first page load after it was itself upgraded; each version of myTavern follows a SillyTavern version, and extensions are updated on the first page load after a myTavern update changes the version it follows. Only third-party extensions that are not disabled and whose `manifest.json` says `"auto_update": true` are updated, waiting a minute at most for each, and they are loaded after the update, so the page runs the new code at once. A notice in the top right corner says the extensions are being updated. With the key off, extensions are updated only by hand under **Manage extensions**; see [Installing extensions](/en/extensions/installing).

While `performance.lazyLoadCharacters` is off, the page reads every character card in full in the background after it starts, and extensions see the complete data of all characters. With it on, only the list fields are read and a card is read when its character is opened. Startup is faster with many characters or over a slow connection, but extensions that rely on complete character data see only the list fields.

`browserLaunch` works like SillyTavern's key of the same name, and only for a server started with `Start.bat` or `start.sh`; `npm start` on its own opens no browser. Nor does Linux without a desktop (a server or a container).

`performance.requestCompression` works like SillyTavern's key of the same name. Each time the page saves the settings it sends all of them to the server, and with many extensions installed they can come to several hundred KB or a few MB. Compression is not needed on the same computer; turn it on when you reach myTavern through a tunnel or a slow connection, where the upload usually shrinks to a fraction of its size. The sizes are numbers (bytes) or strings with a `kb` or `mb` unit.

`extensions.cacheSeconds` lets a browser use the third-party extension files it has kept for that long. Some extensions read several hundred files at one page load, and asking the server about every one of them is much slower through a tunnel. For a day after that time the browser still uses the files it kept first and asks the server in the background, and files that changed take effect at the next page load. Updating or deleting an extension or switching its branch under **Manage extensions**, and having the assistant change files in an extension's folder, make the current browser drop the files it kept, so reloading the page runs the new ones. When extension files change in another way (edited in the folder directly, or updated from another browser), a browser that has loaded them starts to read the new files up to that many seconds late; set the key to `0` while you develop an extension of your own.

## Environment variables

These environment variables are set when starting the server and take precedence over the matching key in `config.json`:

| Environment variable | Overrides | Notes |
|---|---|---|
| `ST_DATA_DIR` | `stDataDir` | SillyTavern's user data folder |
| `MYTAVERN_PORT` | `port` | The port |
| `MYTAVERN_HOST` | `host` | The address to listen on |
| `MYTAVERN_USERNAME`, `MYTAVERN_PASSWORD` | `auth` | The access password; used only when `MYTAVERN_PASSWORD` is set, and never written to `config.json` |
| `MYTAVERN_CONFIG` | none | The path of `config.json`, by default in the myTavern folder |
| `MYTAVERN_DATA_DIR` | `dataDir` | The data folder |
| `MYTAVERN_LOG` | `logGenerations` | `summary`, `full` or `off` |
| `MYTAVERN_ACCOUNTS` | `enableUserAccounts` | `1` on, `0` off; any other value leaves the setting of `config.json` |
| `MYTAVERN_DISCREET_LOGIN` | `enableDiscreetLogin` | `1` on, `0` off; any other value leaves the setting of `config.json` |
| `MYTAVERN_CORS_PROXY` | `enableCorsProxy` | `1` on, `0` off; any other value leaves the setting of `config.json` |
| `MYTAVERN_BROWSER_LAUNCH` | `browserLaunch.enabled` | `1` on, `0` off; any other value leaves the setting of `config.json` |
| `MYTAVERN_REQUEST_COMPRESSION` | `performance.requestCompression.enabled` | `1` on, `0` off; any other value leaves the setting of `config.json` |
| `MYTAVERN_EXTENSION_CACHE` | `extensions.cacheSeconds` | The number of seconds |
| `MYTAVERN_PER_USER_BASIC_AUTH` | `perUserBasicAuth` | `1` on, `0` off; any other value leaves the setting of `config.json` |
| `MYTAVERN_SESSION_TIMEOUT` | `sessionTimeout` | The session length in seconds; a value that is not a number gives the default, `-1` |

There is also `MYTAVERN_BROWSER`, which matches no key: it names the Chromium browser the server takes screenshots of previews with, see [Previews and the workbench](/en/agent/previews).

To start once on another port from the Windows command prompt:

```bat
set MYTAVERN_PORT=8200
npm start
```

## Examples

The file written on the first start, on a computer where no SillyTavern was detected:

```json
{
  "allowKeysExposure": false,
  "allowShell": false,
  "port": 8100,
  "host": "127.0.0.1",
  "stDataDir": "",
  "dataDir": "data",
  "logGenerations": "summary",
  "enableServerPlugins": false,
  "enableServerPluginsAutoUpdate": true,
  "browserLaunch": {
    "enabled": true,
    "browser": "default",
    "hostname": "auto",
    "port": -1
  },
  "performance": {
    "lazyLoadCharacters": false,
    "requestCompression": {
      "enabled": false,
      "minPayloadSize": "256kb",
      "maxPayloadSize": "8mb",
      "timeout": 4000
    }
  },
  "extensions": {
    "autoUpdate": true,
    "cacheSeconds": 600
  },
  "enableUserAccounts": false,
  "enableDiscreetLogin": false,
  "enableCorsProxy": false,
  "sessionTimeout": -1,
  "perUserBasicAuth": false,
  "sso": {
    "autheliaAuth": false,
    "authentikAuth": false,
    "trustedProxies": [
      "::1",
      "127.0.0.1"
    ]
  },
  "rateLimiting": {
    "preferRealIpHeader": false,
    "basicAuthMaxAttempts": 5,
    "accountsLoginMaxAttempts": 5,
    "accountsRecoverMaxAttempts": 5,
    "accountsResetMaxAttempts": 5
  },
  "backups": {
    "allowFullDataBackup": true
  },
  "privateAddressWhitelist": {
    "enabled": false,
    "allowUnresolvedHosts": false,
    "log": {
      "blockedRequests": true,
      "allowedRequests": false
    },
    "allowedRanges": [
      "127.0.0.0/8",
      "::1/128"
    ]
  },
  "sync": {
    "allowPrivateAddressesForUsers": false
  }
}
```

To let a phone on the same local network reach it, change these two keys and leave the rest:

```json
{
  "host": "0.0.0.0",
  "auth": { "username": "me", "password": "a-long-password-of-your-own" }
}
```

To let AI tools run commands, in PowerShell:

```json
{
  "allowShell": true,
  "shellPath": "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
}
```
