---
strategy:
  type: selective
---
Purpose: myTavern only: a card's scripts registering tools for the story AI (dice checks, gallery lookups, rule lookups, settlements) that it calls during a reply; how to write them, where they fit, what to watch for.

[What it is]
myTavern's chat supports tool calls: a card's script registers a tool with SillyTavern.getContext().registerFunctionTool, and the story AI can call it partway through a reply and keep writing with the result. Calls and results stay in the chat history. Tools are unregistered automatically when the script unloads (the chat changes).
This is myTavern's capability; SillyTavern supports function calling too, but does not behave exactly the same. A card that depends on it says so in its creator notes. The player's tool calling mode must not be off.

[How to write one]
```js
SillyTavern.getContext().registerFunctionTool({
  name: 'roll_check',                     // letters, digits, _ and -
  displayName: '检定',
  description: '进行一次能力检定。需要判定行动成败时调用，按返回的结果叙述。',
  parameters: {
    type: 'object',
    properties: {
      能力: { type: 'string', enum: ['力量', '敏捷', '智力', '魅力'] },
      难度: { type: 'integer', description: '5 简单，10 普通，15 困难，20 极难' },
    },
    required: ['能力', '难度'],
  },
  action: async ({ 能力, 难度 }) => {
    const stat = _.get(Mvu.getMvuData({ type: 'message', message_id: 'latest' }), `stat_data.主角.属性.${能力}`, 0);
    const roll = _.random(1, 20);
    const total = roll + Math.floor((stat - 10) / 2);
    return `d20=${roll}，${能力}修正后 ${total}，难度 ${难度}：${total >= 难度 ? '成功' : '失败'}${roll === 20 ? '（大成功）' : roll === 1 ? '（大失败）' : ''}`;
  },
  formatMessage: ({ 能力, 难度 }) => `${能力}检定（难度 ${难度}）`,
});
```

[Where it fits]
- Randomness that must be fixed and fair: checks, gacha draws, loot.
- Lots of reference material of which only a little is needed each time: gallery lookups, item properties (the material lives in script data or the worldbook, returned by name).
- Exact calculation: damage settlement, change in a trade.
Not for: what the AI uses every turn (cheaper put straight into the prompt); simple randomness (EJS can do it).

[Watch for]
- Each tool call adds a request to the turn (the AI writes on after the result returns), raising cost and latency; state in the rules when to call it and when it is not needed.
- The tool's description is the AI's instructions for it: say clearly when to call it and how to use the result. (The habits of the entries in Tools/ apply: when to use, what instead, rules with their consequences.)
- What returns to the AI is a string: write it as a conclusion the AI understands easily.
- A tool can change variables directly too (Mvu.replaceMvuData in action), but that happens before the AI outputs its variable update, and the two may clash; safer is to return only the result and let the AI write the change in its update block, or settle it in a game engine script.
