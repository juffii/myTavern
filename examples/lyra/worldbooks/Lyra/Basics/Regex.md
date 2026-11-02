---
strategy:
  type: selective
---
Purpose: A regex's settings, its destination (display / prompt / the message text), depth limits, naming habits and the most common uses.

[What regexes do]
A card's local regexes replace matched text with something else when messages are shown, when the prompt is sent, or when messages are received. They run in list order.

[Settings]
- find_regex: the regular expression, written /expression/flags (usually g for global, s to let . match line breaks, i to ignore case). Without slashes the whole string is the expression and only the first match is replaced.
- The replacement (the file's body): $1, $2 refer to groups, {{match}} is the whole match, and macros may be used; they are expanded after the replacement.
- source: which text it applies to — ai_output, user_input, slash_command, world_info (entry contents), reasoning (chain of thought).
- destination:
  - { display: true, prompt: false }: changes only what the chat shows; the message text and what is sent to the AI stay the same. For styling and UIs.
  - { display: false, prompt: true }: changes only what is sent to the AI (which also affects worldbook scanning); what is shown stays the same. For "do not send to the AI".
  - both true: changes both; the message text stays the same.
  - both false: rewrites the message itself, for good, when the AI output arrives or the user input is sent. Only for text that truly needs correcting.
- min_depth / max_depth: applies only to messages in this depth range. Depth 0 is the last message, 1 the one before, and so on; unset means no limit. For a prompt regex, the turn a message crosses that depth changes what is sent to the AI, and the chat history after it is processed again (see Basics/Prompt order and insertion positions.md, on the cache), so leave the depth unset or small.
- trim_strings: text removed from the groups before replacing.
- run_on_edit: whether it also runs when a message is edited (by default it does).
- substitute_regex: whether macros in find_regex are expanded (none / raw / escaped); rarely used.

[Naming habits]
- [不发送]xxx: destination prompt, empty replacement: the content is not sent to the AI.
- [隐藏]xxx: destination display, empty replacement: the content is not shown to the player.
- [折叠]xxx, [美化]xxx: destination display: shown another way.
- [界面]xxx: destination display: replaces a placeholder with a frontend UI.
(Chinese cards use these Chinese prefixes; use the naming of the card you work on.)

[Common uses]
1. Not sending a kind of output back to the AI (to save tokens and keep the AI from copying old formats), such as MVU's update block:
```
find_regex: '/<update(?:variable)?>(?:(?!<update(?:variable)?>)[\s\S])*?(?:<\/update(?:variable)?>|$)/gi'
source: { ai_output: true, user_input: true }
destination: { display: false, prompt: true }
```
With no depth, no message's update block is sent. If the AI repeats updates because it cannot see earlier ones, add min_depth: 2 to keep the update block of the latest AI reply.
2. Folding what is shown:
```
find_regex: '/<update(?:variable)?>\s*((?:(?!<update(?:variable)?>)[\s\S])*?)\s*<\/update(?:variable)?>/gi'
source: { ai_output: true, user_input: true }
destination: { display: true, prompt: false }
body:
<details>
<summary>变量更新情况</summary>
$1
</details>
```
3. Replacing a placeholder with a frontend UI (a status bar, an opening page): see UI/Frontend basics.md. When the replacement is a web page, it must be wrapped in a ``` code block for Tavern Helper to render it as a UI; its destination is display, and a separate [不发送] regex removes the placeholder from the prompt.
4. A UI only in the last few messages: give the UI regex max_depth (such as 2), so older messages no longer render it, which reduces lag.
5. Showing the UI at the start of the message instead of at the placeholder at its end:
```
find_regex: '/(.*)<StatusPlaceHolderImpl\/>/s'
body:
the UI code……
$1
```

[Writing regexes]
- Use lazy .*? or a negative lookahead to keep a match from running across blocks; add the s flag to match several lines.
- While streaming, a block may not have ended yet: regexes like "变量更新中" (update in progress) exist for the case with no closing tag.
- Escape slashes as \/; quote find_regex in single quotes in the settings.
- $1, $2, $&, $` in the replacement are replaced with the match, so UI code that contains them literally gets broken (see UI/Frontend basics.md, on how to write it); write $$ for a literal $.
- When done, try_run it on a sample message in its real format.
