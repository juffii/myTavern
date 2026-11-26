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
| auth | none | { "username": "…", "password": "…" }: a login for the whole interface and API. Required when host is not this computer; without it the server does not start |
| stDataDir | found automatically | SillyTavern's user folder, such as "D:/SillyTavern/data/default-user"; empty for none (Getting started/myTavern and SillyTavern.md) |
| dataDir | "data" | myTavern's own data folder (Administration/Data and backups.md) |
| allowShell | false | lets AI tools run commands on this computer (Usage/Agent/Commands on this computer.md) |
| shellPath | bash, else PowerShell | the shell those commands run in |
| allowKeysExposure | false | lets STscript's key commands and extensions read saved API keys in plain text |
| logGenerations | "summary" | the terminal's log of generations: summary writes one line each, with the full prompt and reply in dataDir/logs/generations; full also prints them in the terminal; off logs nothing |
| enableServerPlugins | false | loads server plugins from dataDir/plugins (Scripting/Server plugins.md) |
| enableServerPluginsAutoUpdate | true | updates server plugins cloned with Git before loading them |

Some settings can also be given as environment variables, which take precedence over the file: ST_DATA_DIR for stDataDir, MYTAVERN_PORT for port, MYTAVERN_DATA_DIR for dataDir, and MYTAVERN_LOG for logGenerations.
