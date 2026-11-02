---
strategy:
  type: selective
---
Purpose: Ready-to-use regexes: hiding chain-of-thought and review blocks, sending only the last few status blocks, action choices, hiding opening data, cleaning distant messages, removing clichés, image tags; each with its settings.

Every example's source is ai_output unless stated; add user_input for what may appear in user messages too. The three MVU update regexes are in MVU/Overview and setup.md; the UI placeholder in UI/Status bar.md.

[Hiding chain-of-thought / review blocks]
```
regex/[隐藏]思维链.txt
---
find_regex: '/<(logic_check|thinking)>[\s\S]*?<\/\1>\s*/g'
source: { ai_output: true }
destination: { display: true, prompt: true }
---
```
(An empty replacement: neither shown nor sent back to the AI. To hide it only from the player and leave the latest one for the AI, make the destination display only, and add another one with destination prompt and min_depth 1.)

[Sending only the last few status blocks to the AI]
Old messages' status blocks are useless to the AI and invite copying:
```
regex/[不发送]旧状态块.txt
---
find_regex: '/<status_block>[\s\S]*?<\/status_block>/g'
source: { ai_output: true }
destination: { display: false, prompt: true }
min_depth: 2
---
```

[Action choices: not sent to the AI, shown as buttons]
```
regex/[不发送]行动选项.txt
---
find_regex: '/<selection>[\s\S]*?<\/selection>/g'
source: { ai_output: true }
destination: { display: false, prompt: true }
---
```
Showing them as clickable buttons: UI/Action choice buttons.md.

[Opening data sent to the AI only in the first turn]
```
regex/[不发送]创角数据.txt
---
find_regex: '/<init_data>[\s\S]*?<\/init_data>/g'
source: { user_input: true }
destination: { display: false, prompt: true }
min_depth: 1
---
```
In the same way, the index or instructions a greeting shows the player can be hidden: wrap them in HTML comments such as <!--AI_HIDE_START-->…<!--AI_HIDE_END-->, with find_regex '/<!--AI_HIDE_START-->[\s\S]*?<!--AI_HIDE_END-->/g' and destination prompt.

[The opening marker in distant messages]
When the greeting is a placeholder (such as [开始创建]), it need not be sent to the AI after a few messages: find_regex '\[开始创建\]', destination display and prompt, min_depth 2 (removed from the display too, so older messages no longer render the creation UI).

[Removing clichés (destination display and prompt)]
Ordered "first delete whole stock phrases, then clean up what is left":
```
regex/[去八股]1.套话.txt
---
find_regex: '/(?:[^，。！？\n]{0,12}(?:石子|涟漪)[^，。！？\n]{0,12}[，。]?|空气(?:仿佛|似乎)?(?:凝固|安静)了[^，。！？\n]{0,6}[，。]?|(?:嘴角|唇角)勾起一抹[^，。！？\n]{0,10}[，。]?)/g'
source: { ai_output: true }
destination: { display: true, prompt: true }
---
```
```
regex/[去八股]2.清理多余标点.txt
---
find_regex: '/([，。、；：？！])(?=[，。、；：？！])/g'
source: { ai_output: true }
destination: { display: true, prompt: true }
---
```
- Both have empty bodies: the first deletes the stock phrases, the second the first of two consecutive punctuation marks (the "，。" a deleted sentence leaves becomes "。").
- The stock phrases differ by model: look at a few turns of real output before deciding; deleting whole sentences easily hits the wrong ones, so delete only what is truly empty.
- No depth: a prompt regex with a depth limit changes what is sent in the turn a message crosses that depth, and the cache breaks from that message on.

[Image tags]
When the AI outputs <pic>description</pic>, show it as an image or an image card; another regex with destination prompt removes it from the history. Image address rules: UI/Galleries and CGs.md.

[Checking a regex]
try_run on a reply in its real format, including: no match, several matches, an unclosed tag (mid-stream), and the tag being mentioned in a chain of thought.
