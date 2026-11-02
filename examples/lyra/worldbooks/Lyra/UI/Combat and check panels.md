---
strategy:
  type: selective
---
Purpose: Showing structured judgment blocks the AI outputs (combat rounds, checks, settlements) as panels: the block's output format, the regexes that hide and show it, writing the panel.

[The idea]
For results that deserve a proper presentation (combat judgments, checks, settlements, gacha draws), have the AI output a structured block in or after the story, shown as a panel by a regex and (as needed) kept from the AI. The difference from a status bar: a judgment block is this turn's "event result", output by the AI; a status bar is the "current state", from variables.

[The block's format (given to the AI in a rule entry)]
```yaml
战斗判定:
  rule: 每次发生交锋时，在正文前输出 <battle_judge> 块，先判定再叙述，叙述必须符合判定
  format: |-
    <battle_judge>
    攻方: ${名字}｜${境界}｜DC ${数值}
    守方: ${名字}｜${境界}｜DC ${数值}
    差值: ${数值} → ${判定档位}
    结果: ${胜者} ${一句话结果}
    点评: ${一句角色化的点评}
    </battle_judge>
```
One field per line with a fixed separator makes it easy for the UI to parse.

[The regexes]
- Showing: find_regex '/<battle_judge>([\s\S]*?)<\/battle_judge>/', destination display; the body is the panel UI (a code block), with $1 passing the block's content in.
- Not sending: the same find_regex with destination prompt and an empty replacement (the judgment already shows in the story, so the AI need not see it again; for the AI to remember earlier judgments, set min_depth 2 to remove only older ones).

[The panel's code]
```js
const raw = $('#raw').text();                 // $1 placed in <pre id="raw" hidden>$1</pre>
const fields = Object.fromEntries(raw.split('\n').map(l => l.split(/[:：]\s*/)).filter(p => p.length >= 2).map(([k, ...v]) => [k.trim(), v.join('：').trim()]));
// fields.攻方, fields.结果 …… render in the card's style: the two sides, a DC bar, a result stamp, the comment
```
- Parse forgivingly: the AI sometimes adds spaces, uses full-width colons, or drops a line; show "—" for missing fields instead of failing.
- Play animations once, when it appears.
- Old panels take a lot of room as messages pile up: fold them by default, or give the regex max_depth.

[Judgments computed by EJS instead of output by the AI]
When the judgment comes from an EJS dice roll (see Design/Numeric systems.md, on checks and randomness), the AI can be asked to copy the result EJS gives into the judgment block exactly, and the panel shows it as before; the result is fixed and the presentation still proper.
