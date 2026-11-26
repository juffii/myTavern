---
strategy:
  type: selective
---
Purpose: allowShell, how commands run, their environment, the workspace folder, risks

Tools can run commands on the computer that runs myTavern, for example to run scripts or check files. This is off by default and must be turned on in the configuration.

## Turning it on

Set "allowShell": true in config.json and restart myTavern (Administration/Configuration.md). It is off by default because any script in the page, including a character's scripts, can call the server the same way the interface does, and the server cannot tell them apart.

## How commands run

Commands run only inside a tool call. Each one is asked, with the command shown, unless the permission mode is Bypass permissions or the chat always allows commands. They run with the user's own rights on the computer.

The shell is bash, which on Windows is Git Bash; when bash is missing, PowerShell is used. shellPath in config.json chooses a different shell. A command has 120 seconds by default and at most 600. When the time runs out or the generation is stopped, the command and every process it started are ended. Of each output stream, about 30000 characters are kept, from the start and the end.

## The environment

Commands start in the workspace folder, data/workspace/. These environment variables are set:

| Variable | Value |
|---|---|
| MYTAVERN_URL | the address of myTavern's server |
| MYTAVERN_AUTH | user:password, for logging in to the server |
| MYTAVERN_ROOT | myTavern's installation folder |
| MYTAVERN_DATA, MYTAVERN_LIBRARY | the data folder and its library |
| MYTAVERN_WORKSPACE | the workspace folder |

myTavern's scripts/bin folder, which holds mt-eval, and node_modules/.bin are on the PATH.

## The workspace

data/workspace/ is the tools' own folder for scripts, notes and intermediate results. Tools read and write it without asking.

## Risks

While allowShell is on, anyone who can log in to myTavern can have the server run commands. Take particular care when myTavern can be reached from other devices (Administration/Remote access.md).
