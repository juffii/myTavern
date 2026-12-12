---
strategy:
  type: selective
---
Purpose: every config.json setting and its default, environment variables

Server settings are kept in config.json in the myTavern folder, which is written with the defaults the first time myTavern starts. The settings are read only when the server starts, so restart myTavern after editing the file. The file must stay valid JSON; when it is not, myTavern uses the defaults and says so in the terminal. Sign-in & limits (open registration, GitHub and Discord sign-in, storage quotas) are not in config.json: an admin sets them in the admin panel (Administration/User accounts.md).

| Setting | Default | What it does |
|---|---|---|
| port | 8100 | the server's port |
| host | "127.0.0.1" | the address the server listens on; "0.0.0.0" accepts other devices (Administration/Remote access.md) |
| auth | none | { "username": "…", "password": "…" }: a login for the whole interface and API. When host is not this computer, it is required unless user accounts are on and every enabled admin has a password; otherwise the server does not start |
| stDataDir | found automatically | SillyTavern's user folder, such as "D:/SillyTavern/data/default-user"; empty for none (Getting started/myTavern and SillyTavern.md) |
| dataDir | "data" | myTavern's own data folder (Administration/Data and backups.md) |
| allowShell | false | lets AI tools run commands on this computer, read and write files beyond their own folders, and preview those folders and dev servers' ports; with user accounts, for admins only (Usage/Agent/Files and commands on this computer.md, Usage/Agent/Previews.md) |
| shellPath | bash, else PowerShell | the shell those commands run in |
| allowKeysExposure | false | lets STscript's key commands and extensions read saved API keys in plain text |
| logGenerations | "summary" | the terminal's log of generations: summary writes one line each, with the full prompt and reply in the user folder's logs/generations; full also prints them in the terminal; off logs nothing |
| enableServerPlugins | false | loads server plugins from dataDir/plugins (Scripting/Server plugins.md) |
| enableServerPluginsAutoUpdate | true | updates server plugins cloned with Git before loading them |
| extensions.autoUpdate | true | after an update of myTavern changes the SillyTavern version it follows, the first page load updates the enabled third-party extensions whose manifest.json has "auto_update": true, before loading them (ST's key of the same name) |
| browserLaunch.enabled, .browser, .hostname, .port | true, "default", "auto", -1 | a server started with Start.bat or start.sh opens the app in a browser once it is ready (ST's keys): browser is default, firefox, chrome, edge or brave; hostname auto is the address the server listens on (127.0.0.1 for all addresses); port -1 is the server's own. npm start alone opens none, nor does Linux without a desktop |
| extensions.cacheSeconds | 600 | seconds a browser keeps third-party extension files without asking the server (then one more day of using them while it asks in the background); updating, deleting or switching an extension in Manage extensions, or writing into an extension's folder with the file tools, makes that browser drop them; 0 asks at every load, the setting for developing an extension |
| performance.requestCompression.enabled | false | the page gzips the settings it saves (the whole object at each save, as ST) when they are between minPayloadSize ("256kb") and maxPayloadSize ("8mb"), giving up after timeout (4000) ms; worth turning on behind a tunnel |
| enableUserAccounts | false | user accounts: each person signs in and has a folder of their own, data/<handle>/ (Administration/User accounts.md) |
| enableDiscreetLogin | false | the login page lists no users and asks for the handle and password |
| whitelistImportDomains | ["localhost", "cdn.discordapp.com", "files.catbox.moe", "raw.githubusercontent.com"] | the only sites extensions may download assets (music, sounds, models) from through /api/assets/download |
| enableCorsProxy | false | /proxy/<address> passes a request of myTavern's own pages on to another site, for extensions that read sites which refuse requests from other sites; a user who is not an admin stays under the private address check |
| sessionTimeout | -1 | seconds a session lasts after its last renewal; 0 until the browser closes; negative 400 days |
| perUserBasicAuth | false | with auth and accounts on, the browser's login prompt takes a user's handle and password |
| sso.autheliaAuth, sso.authentikAuth | false | sign in the user a trusted proxy names in Remote-User (Authelia) or X-Authentik-Username (Authentik) |
| sso.trustedProxies | ["::1", "127.0.0.1"] | the addresses (IPs or CIDR, ["*"] for any) whose SSO headers count |
| rateLimiting.preferRealIpHeader | false | rate limits also count by the X-Real-IP or X-Forwarded-For address a proxy gives |
| rateLimiting.basicAuthMaxAttempts | 5 | failed site password attempts per address a minute (0: no limit) |
| rateLimiting.accountsLoginMaxAttempts | 5 | login attempts per address a minute (0: no limit) |
| rateLimiting.accountsRecoverMaxAttempts | 5 | password recovery attempts per address per 5 minutes (0: no limit) |
| rateLimiting.accountsResetMaxAttempts | 5 | wrong Reset Everything codes per address per 5 minutes (0: no limit) |
| backups.allowFullDataBackup | true | users may download a zip of their whole folder (Download Backup) |
| privateAddressWhitelist.enabled | false | the server's outbound requests may not connect to private addresses (this computer, the LAN) except allowedRanges; with user accounts on, requests of users who are not admins are checked anyway, allowing no private address while this is off (Administration/User accounts.md) |
| privateAddressWhitelist.allowUnresolvedHosts | false | lets the check pass names that resolve to no address |
| privateAddressWhitelist.log.blockedRequests | true | logs refused requests in the terminal |
| privateAddressWhitelist.log.allowedRequests | false | logs private addresses let through by allowedRanges |
| privateAddressWhitelist.allowedRanges | ["127.0.0.0/8", "::1/128"] | private addresses (IPs or CIDR) the check lets through, e.g. a local model or ComfyUI |

Some settings can also be given as environment variables, which take precedence over the file: ST_DATA_DIR for stDataDir, MYTAVERN_PORT for port, MYTAVERN_HOST for host, MYTAVERN_USERNAME and MYTAVERN_PASSWORD for auth (used when MYTAVERN_PASSWORD is set, and never written to the file), MYTAVERN_DATA_DIR for dataDir, MYTAVERN_LOG for logGenerations, MYTAVERN_ACCOUNTS, MYTAVERN_DISCREET_LOGIN, MYTAVERN_CORS_PROXY, MYTAVERN_PER_USER_BASIC_AUTH, MYTAVERN_REQUEST_COMPRESSION and MYTAVERN_BROWSER_LAUNCH (1 on, 0 off) for enableUserAccounts, enableDiscreetLogin, enableCorsProxy, perUserBasicAuth, performance.requestCompression.enabled and browserLaunch.enabled, MYTAVERN_EXTENSION_CACHE (seconds) for extensions.cacheSeconds, and MYTAVERN_SESSION_TIMEOUT (seconds) for sessionTimeout. MYTAVERN_CONFIG gives the path of config.json itself. The container image sets the host, the data folder and the config path this way.
