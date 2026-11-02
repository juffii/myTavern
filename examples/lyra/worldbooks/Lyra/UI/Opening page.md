---
strategy:
  type: selective
---
Purpose: Three ways to open — several greetings, an opening page, a custom opening — and a complete opening page example (writing the initial variables, sending the first message).

[Ways to open]
1. Several greetings: each greeting is one opening, and the player swipes to choose. An MVU card puts that opening's <initvar> block at the end of each greeting, wrapped in <UpdateVariable> (see MVU/Overview and setup.md). No code needed; the first choice when there are few openings.
2. An opening page: the greeting holds only a placeholder, which a regex shows as a choosing UI; when the player has chosen, the UI writes the initial variables and sends the first message for the AI to write the opening. For cards with many combinable options (identity, origin, difficulty, companions).
3. A custom opening: the opening page adds inputs where players write their own persona and starting situation, and the AI writes from them.

[What an opening page is made of]
- greetings/0.txt contains only the placeholder, such as <开局页/>. With several entrances (a home page, a custom opening), put different placeholders in different greetings.
- Two regexes:
```
regex/[界面]开局页.txt
---
find_regex: <开局页/>
source: { ai_output: true }
destination: { display: true, prompt: false }
---
(the UI code)
```
```
regex/[不发送]开局页.txt
---
find_regex: <开局页/>
source: { ai_output: true }
destination: { display: false, prompt: true }
---
```
- The UI: shows the options, collects the choices, and on confirmation writes the variables and sends the message.

[A complete example (MVU card)]
````
```
<body>
<div class="op">
  <div class="op-form">
    <h3>选择开局</h3>
    <label class="op-item"><input type="radio" name="start" value="转学生" checked><b>转学生</b> 刚转入白娅所在的班级</label>
    <label class="op-item"><input type="radio" name="start" value="青梅竹马"><b>青梅竹马</b> 两年后与白娅重逢</label>
    <textarea id="extra" rows="3" placeholder="其他要求（可留空）"></textarea>
    <button id="go">开始故事</button>
  </div>
  <div class="op-done" style="display:none">故事已经开始。</div>
</div>
<style>
  .op { --main: #8aa6d4; display: flex; flex-direction: column; gap: 8px; font-size: 14px; }
  .op-form { display: flex; flex-direction: column; gap: 8px; }
  .op h3 { margin: 0; color: var(--main); }
  .op-item { display: block; padding: 8px; border: 1px solid var(--main); border-radius: 8px; cursor: pointer; }
  .op textarea { width: 100%; box-sizing: border-box; resize: vertical; }
  .op button { padding: 8px; border: none; border-radius: 8px; background: var(--main); color: #fff; cursor: pointer; }
  .op button:disabled { opacity: 0.5; }
</style>
<script type="module">
  // each opening: the description sent to the AI + changes to the initial variables (paths start one level below stat_data)
  const STARTS = {
    转学生: { 说明: '<user>是刚转入班级的学生，与白娅素不相识。', 变量: { '白娅.依存度': 10, '世界.当前地点': '2年A班教室' } },
    青梅竹马: { 说明: '<user>是白娅失散两年的青梅竹马，今天在校门口重逢。', 变量: { '白娅.依存度': 40, '世界.当前地点': '校门口' } },
  };

  async function start() {
    const choice = String($('input[name=start]:checked').val());
    const start = STARTS[choice];
    // 1. write the variables of message 0 (this greeting); later messages inherit from it
    await waitGlobalInitialized('Mvu');
    const data = Mvu.getMvuData({ type: 'message', message_id: 0 });
    for (const [path, value] of Object.entries(start.变量)) _.set(data, `stat_data.${path}`, value);
    await Mvu.replaceMvuData(data, { type: 'message', message_id: 0 });
    // 2. send the first user message and have the AI write the opening
    const extra = String($('#extra').val() ?? '').trim();
    const message = [`开局：${choice}。${start.说明}`, extra && `补充要求：${extra}`, '请据此写出故事的开头。'].filter(Boolean).join('\n');
    await createChatMessages([{ role: 'user', message }]);
    await triggerSlash('/trigger');
  }

  function init() {
    // once the story has started (the chat has more than the greeting), no options
    if (getLastMessageId() > 0) {
      $('.op-form').hide();
      $('.op-done').show();
      return;
    }
    $('#go').on('click', errorCatched(async () => {
      $('#go').prop('disabled', true);
      try {
        await start();
      } catch (err) {
        $('#go').prop('disabled', false);
        throw err;
      }
    }));
  }

  $(errorCatched(init));
</script>
</body>
```
````
A card without MVU skips step 1 and writes the choice into chat variables (insertOrAssignVariables({ 开局: choice }, { type: 'chat' })) or straight into the message.

[Points]
- The opening page's descriptions are for the player only; what actually tells the AI is the user message the UI sends, which must state the settings the AI needs.
- For the AI the first message is empty, so the opening's example of style and format has to come from the worldbook's style and output format entries, or be asked for in the message sent.
- Option data (the openings, identities, talents) goes in constants in the UI code, easy for the author to change; with a lot of data, put it in worldbook entries that the UI reads with getWorldbook.
- Prevent double clicks; once a chat has started, show no options that can be used.
- When a choice decides a branch of the world, write the branch into a variable starting with $, and let the worldbook send the matching settings with EJS by it; see EJS/Dynamic prompt examples.md.
- In playtest the page cannot be clicked: set the variables it would write with variables, and send the message it would send as input.
