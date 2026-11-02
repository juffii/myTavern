---
strategy:
  type: selective
---
Purpose: The architecture of an in-game "phone" (a chat app, contacts, a forum, a social feed…): where the data lives, who writes the messages, whether the UI sits in messages or a floating panel, how it connects with the story.

[The player's experience]
The protagonist takes out their phone, messages NPCs, scrolls the feed, reads the news; NPCs message them on their own too; what happens on the phone affects the story, and what happens in the story shows up on the phone.

[The data]
- Chat logs, contacts and posts live in MVU variables (rolling back with messages), for example:
```yaml
手机:
  联系人: { 白芷: { 备注: 白师姐, 未读: 1 } }
  消息: { 白芷: [ { 发: 白芷, 内容: 今晚来药园一趟, 时间: 第3日 19:40 } ] }
  动态: [ { 作者: 沈烬, 内容: …, 时间: … } ]
```
- Limit the message lists (keep each contact's last few dozen, cut by a transform in the schema), or the variables and the variable list keep growing.
- The variable list need not show whole chat logs: show the unread and the last few, which saves tokens.

[Where messages come from]
1. The story AI writes them along the way (simplest): the update rules say "when an NPC messages the protagonist outside the story, insert into /手机/消息/<name>/-". For messages that are not frequent.
2. A secondary AI writes them (the best experience): when the player messages an NPC on the phone, the UI requests a reply with generateRaw (with the NPC's settings, the recent chat log and a summary of the current story) and writes it back to the variables. See Tavern Helper/Secondary AI and automation.md. Mind the cost: give players a switch.
3. Linking with the story: what is agreed on the phone has to reach the story; tell the story AI about important phone conversations as a log or an event (written into 系统.日志, or queued as a pending event).

[Where the UI goes]
- A floating panel (recommended): the phone is global and can be opened any time. A script mounts a phone icon and panel on the page (see Tavern Helper/Buttons and floating panels.md) and reads the latest message's variables.
- A message UI: a tab of the status bar. Simple, but usable only in the latest message.

[The UI's structure]
The phone frame → the home screen (a grid of app icons, the time, unread badges) → each app's pages (chat list → chat window; the feed; a map; settings) → back. A simple router (a variable for the current page + render functions) is enough, no framework; with many pages, Vue (see UI/UIs with Vue.md).

[Size and splitting]
A full phone often has tens to hundreds of thousands of characters of code. Here:
- Build the smallest usable version first: a contact list + a chat window + sending (with a secondary AI reply); confirm it works, then add apps.
- One group of functions per app, written in parts (append); see UI/Organizing large UIs.md.
- Static data (contact avatars, app icons) in constants or the worldbook.

[Watch for]
- When the phone UI changes variables (sending a message), change only the latest message's variables, and leave a record in them so the story AI knows.
- Run phone messages the AI writes through cleanup regexes too (removing clichés and format tags) before showing them.
