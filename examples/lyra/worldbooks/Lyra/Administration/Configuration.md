---
strategy:
  type: selective
---
Purpose: every config.json setting and its default, environment variables

Server settings are kept in config.json in the myTavern folder, which is written with the defaults the first time myTavern starts. The settings are read only when the server starts, so restart myTavern after editing the file. The file must stay valid JSON; when it is not, myTavern uses the defaults and says so in the terminal.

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
| enableUserAccounts | false | user accounts: each person signs in and has a folder of their own, data/<handle>/ (Administration/User accounts.md) |
| enableDiscreetLogin | false | the login page lists no users and asks for the handle and password |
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

Some settings can also be given as environment variables, which take precedence over the file: ST_DATA_DIR for stDataDir, MYTAVERN_PORT for port, MYTAVERN_HOST for host, MYTAVERN_USERNAME and MYTAVERN_PASSWORD for auth (used when MYTAVERN_PASSWORD is set, and never written to the file), MYTAVERN_DATA_DIR for dataDir, MYTAVERN_LOG for logGenerations, MYTAVERN_ACCOUNTS, MYTAVERN_DISCREET_LOGIN and MYTAVERN_PER_USER_BASIC_AUTH (1 on, 0 off) for enableUserAccounts, enableDiscreetLogin and perUserBasicAuth, and MYTAVERN_SESSION_TIMEOUT (seconds) for sessionTimeout. MYTAVERN_CONFIG gives the path of config.json itself. The container image sets the host, the data folder and the config path this way.
