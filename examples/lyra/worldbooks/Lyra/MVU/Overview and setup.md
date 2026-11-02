---
strategy:
  type: selective
---
Purpose: What MVU is; the scripts, entries and regexes every MVU card needs (ready to copy); the order of setting it up; initial variables for different openings; special variable names.

[What MVU is]
The MVU (MagVarUpdate) variable framework is a Tavern Helper script. The current version is MVU zod: the schema is written in zod, the AI outputs update commands as JSON Patch at the end of its reply, and MVU parses them, updates the variables, validates and corrects them with the schema, and stores them in that message.
- Variables live under stat_data in each message's variables; every message stores its own updated values, so deleting or rerolling a message rolls the variables back naturally, and old messages can be hidden freely.
- The flow: initial variables → after message 0's update → after message 1's → …. Update commands in user inputs and greetings run too.
- After processing an AI reply, MVU appends the placeholder <StatusPlaceHolderImpl/> at its end, which a regex can replace with a status bar; see UI/Status bar.md.
- Tavern Helper and Prompt Template, which it depends on, are built into myTavern; nothing needs installing.

[The complete set]
An MVU card needs at least the following (paths as in the tools' file tree; replace the card and book names with the real ones).

characters/<card>/scripts/MVU.js
```
---
---
import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';
```

characters/<card>/scripts/变量结构.js (the schema script; any name): defines the schema in zod and registers it; see MVU/Schema.md.

worldbooks/<book>/[initvar]变量初始化勿开.txt: the initial variables. It must stay disabled.
```
---
enabled: false
strategy:
  type: constant
recursion:
  prevent_incoming: true
  prevent_outgoing: true
---
世界:
  当前时间: 2024-04-08 10:45
白娅:
  依存度: 35
```

worldbooks/<book>/变量列表.txt (the variable list): tells the AI the current variables; at depth 0 with an order below 100. Depth-0 entries and the preset's in_chat prompts (chain of thought, style, length and other demands, usually order 100) are sorted together by order; below 100 is what puts it right after the latest user input and before the preset's demands.
```
---
strategy:
  type: constant
position:
  type: at_depth
  depth: 0
  order: 10
recursion:
  prevent_incoming: true
  prevent_outgoing: true
---
---
<status_current_variable>
{{format_message_variable::stat_data}}
</status_current_variable>
```

worldbooks/<book>/[mvu_update]变量更新规则.txt and [mvu_update]变量输出格式.txt (the update rules and the output format): how to write them is in MVU/Variable prompts.md. The output format goes at depth 0 with order 20 (right after the variable list, for the same reason). The update rules do not change between turns, so they go after the character definition (the analysis steps of the output format make the AI recall them) — not at a position such as depth 4, which costs several re-processed messages every turn (see Basics/Prompt order and insertion positions.md, on the cache). Give both the same recursion: { prevent_incoming: true, prevent_outgoing: true }.

The regexes (all with source ai_output and user_input):
```
regex/[不发送]去除变量更新.txt
---
find_regex: '/<update(?:variable)?>(?:(?!<update(?:variable)?>)[\s\S])*?(?:<\/update(?:variable)?>|$)/gi'
source: { ai_output: true, user_input: true }
destination: { display: false, prompt: true }
---
```
```
regex/[折叠]变量更新中.txt
---
find_regex: '/<update(?:variable)?>\s*((?:(?!<\/?update(?:variable)?>)[\s\S])*)$/gi'
source: { ai_output: true, user_input: true }
destination: { display: true, prompt: false }
---

<details>
<summary>变量更新中{{random::.::..::...}}</summary>
$1
</details>
```
```
regex/[折叠]完整变量更新.txt
---
find_regex: '/<update(?:variable)?>\s*((?:(?!<update(?:variable)?>)[\s\S])*?)\s*<\/update(?:variable)?>/gi'
source: { ai_output: true, user_input: true }
destination: { display: true, prompt: false }
---

<details>
<summary>变量更新情况</summary>
$1
</details>
```
All three make sure one match never runs across another <UpdateVariable>. Use them as they are; do not rewrite them with .*: many presets' chains of thought mention this tag, and .* would swallow everything from there to the real update block, folding the whole story away or deleting it from the history sent to the AI.

With a status bar, add [不发送]界面占位符 and [界面]状态栏 as well; see UI/Status bar.md.

[Order of setting up]
1. Work out with the author which variables are needed: what state they record, what changes them, what they are used for (staged personas, event triggers, UIs). The variables are the base of everything after.
2. Write the schema script.
3. Write the initial variables, and check the whole card (which parses the initial variables with the schema).
4. Write the variable list, the update rules, the output format and the three regexes.
5. Send prompts dynamically by variable with EJS (staged personas, events); see EJS/Dynamic prompt examples.md.
6. Build the status bar, the opening page and other UIs where needed.
7. Test: playtest a few turns (variables are initialized only in a new chat, which the playtest opens). For the author's own test, ask them to start a new chat: the log viewer in the Tavern Helper settings should show the schema registered, the variable manager → message shows stat_data, and after "推进剧情" (move the story on) the AI should output <UpdateVariable>.

[Initial variables for different openings]
- In full: write the block below at the end of the greeting; that opening ignores the [initvar] entry completely:
```
开局剧情……

<UpdateVariable>
<initvar>
世界:
  当前时间: 2025年4月7日 08:42
白娅:
  依存度: 15
</initvar>
</UpdateVariable>
```
- As changes: on top of [initvar], change only a few values, with an update command at the end of the greeting:
```
<UpdateVariable>
<JSONPatch>
[
  { "op": "replace", "path": "/白川璃/挫折剧情开关", "value": true }
]
</JSONPatch>
</UpdateVariable>
```
Wrapped in <UpdateVariable>, the regexes above fold it in the display and keep it from the AI.

[Special variable names]
- Starting with _ (such as _类型): the AI can see it but cannot update it; its update commands have no effect on it.
- Starting with $ (such as $类型): macros such as {{format_message_variable}} leave it out, so the AI cannot see it, but scripts and EJS can use it. For variables only scripts or EJS decide by (opening branches, event flags).

[Separate model parsing]
In the MVU settings, players choose "with the AI output" (the story AI also outputs the update commands) or "separate model parsing" (story and variable update are two requests). By entry name:
- entries containing [mvu_update] are sent only to the AI that updates variables;
- entries containing [mvu_plot] only to the AI that writes the story (story chain of thought, prose style, for example);
- entries with neither go to both.
So the names of the update rules and the output format contain [mvu_update]. Separate parsing uses only the last two messages plus these entries; sensible entries cost no extra tokens.

[Common problems]
- The AI does not output <UpdateVariable>: other prompts take too much attention, or the output format did not take effect; add an emphasis of the output format at depth 0.
- The AI updates numbers as strings: use z.coerce.number() in the schema.
- The AI leaves out fields when adding an object, and the update fails: give secondary fields defaults with .prefault('待初始化') and the like.
- Old cards use commands of the form _.set('path', old value, new value);//reason. MVU still supports them, but new cards use JSON Patch.
