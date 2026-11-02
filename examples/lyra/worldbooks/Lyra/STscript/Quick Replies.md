---
strategy:
  type: selective
---
Purpose: What Quick Replies (QR) are, building a set of buttons (sending fixed text, running scripts, choosing from a popup), running them automatically, using them with a card, and creating and managing them with commands.

[What they are]
Quick Replies are a row of buttons above the input box; behind each is some text or STscript, run with one click. Buttons are grouped into Quick Reply sets, which can be enabled globally or only in a particular chat.

[Common uses]
- Frequent commands: "继续" (continue), "总结一下" (sum up), "推进时间" (move time on) — the button sends fixed text.
- Menus: the button offers a choice (/buttons) or asks for input (/input), then sends something by the result.
- Automatic runs: set to run at moments such as the chat starting or after an AI reply (checking variables after each reply, for example).
- A set of buttons for a card: explain in the creator notes how to import it, or have a script enable the set when the card opens.

[A button's script]
```
/buttons labels=["探索附近","休息","查看地图"] 接下来做什么？ |
/if left={{pipe}} rule=eq right=查看地图 {:
  /echo 地图功能见状态栏
:} else={:
  /send {{pipe}} | /trigger
:}
```

[Managing them with commands]
You can create them for the author with run_command:
```
/qr-set-create 冒险快捷
/qr-create set=冒险快捷 label=继续 /send 继续 | /trigger
/qr-create set=冒险快捷 label=推进时间 /send （时间推进到下一个时段） | /trigger
/qr-set 冒险快捷
```
Say what you will create first; when buttons of the same name may exist, look with /qr-list.

[Compared with the card's other features]
| Need | Use |
|---|---|
| A few fixed shortcuts | Quick Replies |
| Choices that change with the story every turn | AI-output choices + a button UI (UI/Action choice buttons.md) |
| Complex panels and settings | a script's floating panel (Tavern Helper/Buttons and floating panels.md) |
Quick Replies are not exported with the card (they are the player's own, local); features that depend on them must allow for players who did not import them.
