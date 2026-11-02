---
strategy:
  type: selective
---
Purpose: A status bar from MVU's placeholder and two regexes: a complete example and design advice.

[How]
MVU appends <StatusPlaceHolderImpl/> to the end of every AI reply it has processed. Two regexes: one keeps it from the AI, one shows it as a UI. A card without MVU can have the AI output a tag of its own (such as <status_block>…</status_block>) and replace the tag's content with a UI.

```
regex/[不发送]界面占位符.txt
---
find_regex: <StatusPlaceHolderImpl/>
source: { ai_output: true }
destination: { display: false, prompt: true }
---
```

```
regex/[界面]状态栏.txt
---
find_regex: <StatusPlaceHolderImpl/>
source: { ai_output: true }
destination: { display: true, prompt: false }
max_depth: 2
---
(the UI code, below)
```
max_depth 2 shows the status bar only in the last few messages and stops rendering it in older ones, which reduces lag; leave it unset to show it in every message.

[A complete example]
In the body of [界面]状态栏 (the whole thing wrapped in ```):
````
```
<body>
<div class="sb">
  <div class="sb-head"><span>白娅</span><i class="fa-solid fa-chevron-down sb-arrow"></i></div>
  <div class="sb-body">
    <div class="sb-row"><span>依存度</span><span data-path="白娅.依存度">--</span></div>
    <div class="sb-bar"><div class="sb-fill" data-bar="白娅.依存度"></div></div>
    <div class="sb-row"><span>上装</span><span data-path="白娅.着装.上装">--</span></div>
    <div class="sb-row"><span>时间</span><span data-path="世界.当前时间">--</span></div>
    <button class="sb-btn" id="gift">送一颗薄荷糖</button>
  </div>
</div>
<style>
  .sb { --main: #d48aa6; font-size: 14px; border: 1px solid var(--main); border-radius: 8px; overflow: hidden; }
  .sb-head { display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; cursor: pointer; color: var(--main); font-weight: bold; }
  .sb-body { padding: 4px 10px 10px; }
  .sb-row { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; }
  .sb-row span:last-child { text-align: right; word-break: break-all; }
  .sb-bar { height: 6px; border-radius: 3px; background: rgba(127, 127, 127, 0.25); margin: 2px 0 6px; }
  .sb-fill { height: 100%; width: 0; border-radius: 3px; background: var(--main); transition: width 0.4s; }
  .sb-btn { margin-top: 6px; width: 100%; padding: 4px; border: 1px solid var(--main); border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
</style>
<script type="module">
  const message_id = getCurrentMessageId();
  let last = '';

  function render(stat) {
    $('[data-path]').each(function () {
      const value = _.get(stat, $(this).attr('data-path'));
      $(this).text(value == null ? '--' : typeof value === 'object' ? JSON.stringify(value) : String(value));
    });
    $('[data-bar]').each(function () {
      const value = Number(_.get(stat, $(this).attr('data-bar'))) || 0;
      $(this).css('width', `${_.clamp(value, 0, 100)}%`);
    });
  }

  function refresh() {
    const stat = _.get(Mvu.getMvuData({ type: 'message', message_id }), 'stat_data', {});
    const json = JSON.stringify(stat);
    if (json !== last) {
      last = json;
      render(stat);
    }
  }

  async function init() {
    await waitGlobalInitialized('Mvu');
    refresh();
    setInterval(refresh, 2000); // also refreshes after the variable manager or a script changes things
    $('.sb-head').on('click', () => {
      $('.sb-body').toggle();
      $('.sb-arrow').toggleClass('fa-chevron-down fa-chevron-right');
    });
    $('#gift').on('click', errorCatched(async () => {
      const data = Mvu.getMvuData({ type: 'message', message_id });
      _.update(data, 'stat_data.白娅.依存度', v => _.clamp((Number(v) || 0) + 5, 0, 100));
      await Mvu.replaceMvuData(data, { type: 'message', message_id });
      toastr.success('白娅收下了薄荷糖');
      refresh();
    }));
  }

  $(errorCatched(init));
</script>
</body>
```
````
The example's button changes the variable directly; a real card also logs the action in a variable (see the last section of MVU/Variable prompts.md), and allows actions only when the UI belongs to the latest message (getCurrentMessageId() === getLastMessageId()).
Values are written with .text(), which escapes them: never build HTML from variable values with string concatenation.

[A text-only status bar]
Without interaction, the replacement can be just HTML with macros, which are replaced when shown too:
```
<div style="border:1px solid #d48aa6;border-radius:8px;padding:4px 8px;font-size:14px">
💖 白娅依存度：{{format_message_variable::stat_data.白娅.依存度}}
</div>
```
But showing only numbers means little — players can open the variable manager themselves. A status bar is better as an informative, interactive UI (stage names, portraits, quests, folding details).

[At the start of the message]
Change find_regex to '/(.*)<StatusPlaceHolderImpl\/>/s', and in the body write the UI code followed by a line with $1.

[Design advice]
- Agree with the author first on what it shows and its style (colors, folding, portraits), then write it.
- Group information and fold it, with only the most important part open by default; on a phone the core information fits one screen.
- With many fields, generate the rows in a loop instead of writing each one by hand; show object variables (inventory, titles) as lists.
- When variables are not initialized (stat_data empty), show placeholders instead of failing.
- When done, render it at phone width with mt-eval and measure it, with a fake AI message carrying the placeholder (see Tools/Shell and workspace.md).
