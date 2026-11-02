---
strategy:
  type: selective
---
Purpose: Having the AI offer action choices at the end of its reply, shown as clickable buttons (filling the input box or sending directly): the output format entry, two regexes and the button UI code.

[The output format entry (constant, depth 0, ordered near the output protocol; [mvu_plot] in its name)]
```yaml
行动选项:
  rule:
    - 在正文（和状态栏）之后给出 4 个行动选项，紧接剧情，引导不同走向
    - 至少一个推进剧情、一个日常互动；每个不超过 40 字
    - 只写主角可能的行动，不替主角做决定
  format: |-
    <selection>
    1. ${选项}
    2. ${选项}
    3. ${选项}
    4. ${选项}
    </selection>
```

[Regex 1: not sent to the AI]
```
---
find_regex: '/<selection>[\s\S]*?<\/selection>/g'
source: { ai_output: true }
destination: { display: false, prompt: true }
---
```

[Regex 2: shown as buttons (destination display, max_depth 0: only the latest message shows buttons)]
````
---
find_regex: '/<selection>\s*([\s\S]*?)\s*<\/selection>/'
source: { ai_output: true }
destination: { display: true, prompt: false }
max_depth: 0
---
```
<body>
<pre id="raw" hidden>$1</pre>
<div class="opts"></div>
<style>
  .opts { display: grid; gap: 6px; font-size: 14px; }
  .opt { text-align: left; padding: 8px 10px; border: 1px solid rgba(127,127,127,.4); border-radius: 8px; background: transparent; color: inherit; cursor: pointer; }
  .opt:hover { background: rgba(127,127,127,.12); }
  .tip { font-size: 12px; opacity: .6; }
</style>
<script type="module">
  const raw = $('#raw').text();   // the choices as written (HTML tags in them are dropped)
  const items = raw.split('\n').map(s => s.replace(/^\s*(?:\d+[.、]|[-•*])\s*/, '').trim()).filter(Boolean);
  for (const text of items) {
    $('<button class="opt">').text(text).appendTo('.opts').on('click', errorCatched(async () => {
      // fill the input box so the player can edit before sending; to send directly use '/send … | /trigger'
      await triggerSlash(`/setinput ${text.replace(/\|/g, '\\|')}`);
    }));
  }
  $('<div class="tip">点击选项填入输入框</div>').appendTo('.opts');
</script>
</body>
```
````
Notes:
- The choices reach the UI through a hidden <pre> ($1 is replaced with them), read as plain text with .text(); color tags the AI adds are dropped and do not get into the text sent.
- max_depth 0: only the last message shows buttons, and old messages' choices can no longer be clicked. (This regex only matches for the display; older messages' choices still show as text — add one more regex with destination display, min_depth 1 and an empty replacement to hide them.)
- Sending directly: await triggerSlash(`/send ${text} | /trigger`); | is the pipe in slash commands, so escape | in the choice's text.

[Style]
Follow the card's overall style (see UI/Visual design.md). When the AI outputs emoji or colors in front of choices, the UI can keep them (.html() instead of .text()), but consider whether the AI's HTML is safe and whether it breaks the layout.

[Testing]
try_run regex 2 on a sample reply with <selection> to see the replacement is complete; playtest to see whether the AI outputs choices every turn.
