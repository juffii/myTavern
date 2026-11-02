---
strategy:
  type: selective
---
Purpose: A multi-step character creation UI where players build their own character: the flow, point allocation, preset options and custom input, the creation data for the AI, writing the initial variables, sending the first message; with the core code.

[The flow]
The greeting holds only a placeholder (such as [开始创建]) → a regex (destination display, max_depth 1) replaces it with the creation UI → the player fills it in over several steps → the last step previews and confirms → the UI writes the initial variables and sends a user message containing the creation data → the AI writes the opening from it and completes the variables.
Also: a [不发送] regex removes the placeholder from the prompt, and the creation data is sent to the AI only in the first turn (see Regex/Common regexes.md, on opening data sent only in the first turn).

[Designing the steps]
Typically a handful of steps:
1. Basics: name, gender, age, appearance (preset choices + free text).
2. Origin / profession / race: chosen from cards, each explaining the starting attributes and location it brings.
3. Attribute points: a fixed total, plus and minus buttons, the remaining points and derived values shown live.
4. Talents / skills / traits: several choices with a limit, possibly mutually exclusive.
5. The opening: one of a few openings, or described freely; difficulty.
Last: a summary preview, a "random" button, going back to change things.

[The data (constants in the UI code, easy for the author to change)]
```js
const CONFIG = {
  点数: 20,
  属性: ['力量', '敏捷', '体质', '智力', '魅力'],
  出身: {
    将门之后: { 说明: '自幼习武', 加成: { 力量: 2 }, 开局: '北境军营' },
    书香门第: { 说明: '饱读诗书', 加成: { 智力: 2 }, 开局: '京城' },
  },
  天赋上限: 2,
  天赋: { 过目不忘: '学习速度加倍', 天生神力: '力量 +3，智力 -1' },
};
```

[Building the creation data]
On confirmation, shape the choices into YAML in a tag sent to the AI; mark fields left empty as [AI请填充] for the AI to complete:
```js
function buildInitData(form) {
  const yaml = YAML.stringify({
    主角: {
      姓名: form.姓名 || '[AI请填充]',
      外貌: form.外貌 || '[AI请填充]',
      出身: form.出身,
      属性: form.属性,
      天赋: form.天赋,
    },
    开局: form.开局,
  });
  return `<init_data>\n${yaml}</init_data>\n请根据以上创角数据：1. 写出故事的开头；2. 在变量更新中写入全部初始值，[AI请填充] 的字段按设定合理填写。`;
}
```
For fixed values (attribute points, origin bonuses), more reliable is for the UI to write them straight into message 0's variables, leaving only the descriptive parts to the AI:
```js
await waitGlobalInitialized('Mvu');
const data = Mvu.getMvuData({ type: 'message', message_id: 0 });
_.set(data, 'stat_data.主角.属性', form.属性);
_.set(data, 'stat_data.主角.出身', form.出身);
_.set(data, 'stat_data.进程.阶段', '开局');
await Mvu.replaceMvuData(data, { type: 'message', message_id: 0 });
await createChatMessages([{ role: 'user', message: buildInitData(form) }]);
await triggerSlash('/trigger');
```

[Interaction details]
- Each step has back/next and a progress indicator; when the current step is invalid, next is disabled with the reason.
- Point allocation: each attribute has a minimum and maximum; continue only with 0 points left (or allow keeping some).
- A random button fills in a valid complete character for the player to adjust.
- The form's state survives the player looking away and back: keep it in sessionStorage or script variables.
- Once the chat has started (more than the greeting), show only a summary of the character and allow no submission (getLastMessageId() > 0).
- Prevent double submission: disable the button on click.

[Size]
A full creation UI often runs to tens of thousands of characters of code. Write it in parts as in UI/Organizing large UIs.md: structure and styles first, then each step's render function, then the submission logic.
In playtest the form cannot be clicked: set the variables it would write and send the message buildInitData would build.
