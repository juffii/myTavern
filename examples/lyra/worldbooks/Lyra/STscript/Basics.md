---
strategy:
  type: selective
---
Purpose: STscript (slash command script) syntax: commands and arguments, pipes, variables, closures, conditions and loops, comments; where it is written (the input box, Quick Replies, run_command, triggerSlash in scripts).

[Where it is used]
- The input box: input starting with / runs as commands.
- Quick Replies (QR): the scripts behind buttons; see STscript/Quick Replies.md.
- Your run_command tool: runs commands and returns the result (the author may be asked first, by their permission settings).
- Tavern Helper scripts and UIs: await triggerSlash('/command').
- EJS: await execute('/command').

[Syntax]
- A command: /name named=value unnamed. For example: /echo severity=warning 注意！
- Several commands are joined with |, and each one's result (the pipe) goes to the next as its unnamed argument: /gen 写一句诗 | /echo
- The {{pipe}} macro is the previous command's result.
- Quote values with spaces: "a value with spaces"; a literal | is written \|.
- Comments: /# this is a comment

[Variables]
- Chat variables: /setvar key=name value, /getvar name, /addvar key=name value (adds numbers or appends to arrays), /incvar name, /decvar name.
- Global variables: /setglobalvar, /getglobalvar and so on.
- In macros: {{getvar::name}}, {{getglobalvar::name}}.
- Temporary variables: /let x 1, /var x 2, {{var::x}} (scoped to the current script).
Note: these are ST's own variables, not the same thing as MVU's stat_data.

[Closures, conditions, loops]
```
/if left={{getvar::好感}} rule=gte right=50 {:
  /echo 好感已经很高了
:} else={:
  /echo 还需要努力
:}

/times 3 {: /echo 第 {{timesIndex}} 次 :}

/while left={{getvar::n}} rule=lt right=5 {: /incvar n :}
```
- {: … :} is a closure (commands run later).
- rule: eq, neq, lt, lte, gt, gte, in, nin, not.

[Generation]
- /send text: sends a message as the user (no reply triggered).
- /trigger: makes the AI reply.
- /gen prompt: generates text in the background (with the current context); the result goes to the pipe. /genraw has no context.
- /sys text: sends a narrator (system) message.

[Debugging]
- A wrong command fails with the reason; run_command returns the error to you.
- /echo shows intermediate results.
- Unsure whether a command exists or how its arguments go: try the simplest version first. The command list is in STscript/Common commands.md.
