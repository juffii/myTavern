# The example card Haiye

<script setup>
import { withBase } from 'vitepress'
</script>

Haiye (《骇夜》, "the horror night") is myTavern's example character card: a horror card about rule-bound dungeons, in the "infinite flow" genre. It is complete and playable, made to show how agent-style roleplay is done: the rules of the game live in a script, and the model moves time forward, moves around, looks at things and makes checks with tools while it writes; a dungeon is structured data, with a map, a clock, people who follow routines and timed events; the prompt is laid out for the cache; the interface and the tools share one state.

The player falls asleep one night and wakes up on a stranger's sofa: the qualifying dungeon "The Night of the Cannibal" (【食人魔之夜】). Those who survive become residents of Building 7 of Xingfu Estate, a tower with no way out where it is always night. They buy food from the vending machine and take the elevator to the next dungeon, "The Rite of the Dark Sea" (【溟神祭】). Once the dungeons in the data have been played, the model improvises new ones. The card's text is in Chinese.

## What it shows

| Practice | In this card |
|---|---|
| The rules are in an engine, not in the prompt | Time, routes, locked doors, routines, events, wounds, hunger, loops and pay are all worked out by the engine in a script; the model decides what to do and how to write it |
| A reply is a flow | The model first moves time forward or moves with a tool, gets back what the new place looks like, the events that fell due and what happened to people, and then writes from that |
| A dungeon is data | Each dungeon is one YAML entry: map, clock, rules, people's aims and reactions, clues, events, the truth behind it, endings, memories |
| The data comes as the story goes | At the start the model knows only what kind of place the dungeon is and what is around the player as they wake; other places, people and the truth reach it in tool results when they come into play; an ending only when it is reached |
| Only facts | What the engine carries out is not explained to the model: how many goldfish swim in the tank is written in the description, and what the goldfish mean is for the player to find out |
| The world goes on by itself | People move by their routines and timed events happen on time; if the player does nothing, the dungeon still moves on |
| Few, general tools | Four tools: check, update, lookup, ask; none is written for one dungeon |
| The start of the prompt does not change | Fixed rules and people come first; the current dungeon as it is at its start sits just before the chat history and changes only with the dungeon; data handed over later stays in the chat history; the moment's situation is at depth 0 |
| The interface and the tools share the state | The minimap, the floating windows and the vending machine read and write the chat variable the tools write; actions picked in the interface go into an action list and reach the model with the player's message; purchases are made by the engine directly, and are undone with a regenerate as well |

## Downloading and importing

| File | Contents |
|---|---|
| <a :href="withBase('/examples/haiye/骇夜.json')" download>骇夜.json</a> | The character card, with the worldbook 骇夜, two Tavern Helper scripts and five scoped regexes embedded |

Before using it you need:

- The Tavern Helper extension installed; see [Tavern Helper and Prompt Template](/en/extensions/tavern-helper).
- A chat completion preset with places for world info, the character description and the chat history. The card brings no preset: how to play, how to use the tools and the style are in its worldbook. The preset's **Context Size** must hold a whole dungeon's story, 128k or the model's maximum is advised; its **Max Response Length** needs at least 8000, since one reply holds several tool calls and a passage of story. The default preset has 4095 and 300 there; raise them first.
- A connection and model that can call tools, and **Tool calling** in the **Agent** panel set to something other than **Off**; see [The chat as an agent session](/en/agent/overview). The card is written for models of Claude's class; weaker models often forget to call the tools.

To import:

1. In the character list, click **Import Character from File** and choose `骇夜.json`. After the import, myTavern asks whether to import the embedded worldbook as a worldbook of its own and link it to the character; choose to import it.
2. Open the character. myTavern asks whether to allow the card's embedded regex scripts; allow them. Tavern Helper asks whether the card's scripts may run; allow it.

The first message is the opening page: a title screen, where **开始** (Start) leads to choosing a character. You can play the ready-made character 邵澜, or make your own: fill in a name, gender, age, occupation (your own, or one of the presets), looks and what they were doing before they fell asleep, write up to two specialties (or none) and raise five attributes (体魄 body, 身手 agility, 感知 perception, 智力 intellect, 心志 nerve): each starts at 20, and 50 more points go on them 5 at a time. When you click **睁开眼** (Open your eyes), the opening page gives way to the card's own opening, which ends as the player wakes up: that is the story's first message, and the player goes on with their first action.

![The opening page in the first message: a character of one's own, a nurse, with specialties and attributes chosen](/screenshots/zh/example-card-create.jpg)

The model usually asks for several steps in one reply. Each request to the model is one step, and the limit is **Tool call recursion limit** in the **Agent** panel, 6 by default; if replies often stop halfway, raise it. In the chat each tool call shows as one short line, such as 「变动 · 去厨房 · 2分钟」, without its arguments and results: they hold what the player has not found yet.

### In SillyTavern

The card also plays in SillyTavern, from the same file and with the same import steps: import the embedded worldbook, allow the scoped regexes, and let Tavern Helper run the scripts. In addition:

- Turn on **Enable function calling** in **AI Response Configuration**. The connection's **Prompt Post-Processing** must not be one of the options marked *no tools*. When the connection cannot call tools, opening the card shows a notice.
- The preset's context size and maximum response length are as above.

SillyTavern keeps each step of a reply as messages of its own: what the model wrote in that step, and a **Tool calls** message; the card's interface shows them as one reply. A reply carries out at most 5 rounds of tool calls; the results of the 5th remind the model to write the story from them. Regenerating or swiping rewrites only the last message, and the tool calls before it stay, with what they changed; deleting a reply also deletes the tool-call messages before it, and what those calls changed in the game is undone with them.

## What is in the card

| Part | Contents |
|---|---|
| Character card | The description (the world of 骇夜 and its system's rules), the greeting and the creator's notes; `{{char}}` is the world itself |
| Scoped regexes | Five display-only regexes: one shows the placeholder in the greeting as the opening page, four show the action block in the player's messages as tags |
| Worldbook 骇夜 | 11 entries in two folders: in 提示词 (prompt), 6 constant entries, 3 explaining how to play, the tools and the style and 3 each holding one macro; in 资料 (data), 5 disabled YAML entries holding the game data |
| Script 骇夜·引擎 (engine) | The rules engine, the four tools, the three macros and the choice dialog |
| Script 骇夜·界面 (interface) | The minimap and the floating windows, the action list, the vending machine, the settlement notice, the death screen, and what the opening page calls to make the character |

Both scripts are built from source in the repository, in `examples/haiye/src/`; see the end of this page.

## A reply is a flow

In myTavern the model can call tools in the middle of writing a reply and go on after it sees the results; see [The chat as an agent session](/en/agent/overview). This card's play rests on that: only a tool can move time forward.

Take one turn near the start. It is 03:59; the player, in the living room, knocks on the door of the second bedroom and asks quietly how many people are inside. The model's reply goes like this:

1. It calls `update` with `minutes` set to 1: saying a few words takes a minute.
2. The engine moves time to 04:00. A timed event falls due at that minute: a wooden owl springs out of the clock in the corner and calls "the game begins", and the front door clicks. At the same time, people move by their routines: the one in the bathroom goes into the kitchen, and the one by the front door goes out. The engine returns the event's text as the result.
3. The model writes from the result: the owl's call, the click of the door, the water in the bathroom stopping, the companion in the bedroom starting to shake.

At the start the model already has the living room and the data of three people: the two companions, and 素霞 in the bathroom. So the model knows where the one in the bathroom went; her routine is in her data. The one by the front door, in the dark, has not come into play, and the model does not know who made the door click; like the player, it only hears the click.

![One reply: the model calls update to move one minute forward, the event that fell due comes back with the result, and it goes on writing](/screenshots/zh/example-card-tools.jpg)

## The four tools

The script registers four tools with `registerFunctionTool`; see [Registering AI tools](/en/dev/tools-api).

| Tool | Purpose |
|---|---|
| `update` | Records what changed in this step: moving, time spent, looking at one thing, things gained and used up, changes to people, clues a companion learns, doors and other flags, clues, rules, what someone ate, drank or took in in the dungeon, buying from the vending machine, eating, taking the elevator |
| `check` | A d100 against a target, the attribute plus a specialty, difficulty and circumstances: at or under the target succeeds, up to 20 over succeeds at a cost, more fails; 01–05 always succeed and 96–100 always fail. Before rolling, the model writes down what failure costs and what the partial cost is, and the tool carries out the one the roll calls for |
| `lookup` | Read only. The data already handed to the model: the names and ways of the whole map, every detail of a place visited, the data of people who have come into play and how they are now, the rules and clues the player knows, the vending machine's prices. What has not been handed over cannot be looked up |
| `ask` | Opens a dialog with options so the player makes a key choice themselves; once they have chosen, the model goes on writing |

The fields of `update` are carried out in a fixed order: first the outcome of the action (flags and changes to people), then moving, then the time spent, and last looking, taking and buying. For a move, the engine finds the shortest way on the map and adds the time it takes; when a door is locked, a floor's gate needs more income or there is no way, that part is refused, and the result says why in a line starting with 【未执行】 (not done), from which the model goes on.

When time moves forward, the engine does three things in turn: it reports the events that fall due, in time order; it moves people by their routines; it lets hunger grow. When what an ending waits for really happens in the story (an event falls due, a flag is set), the engine ends the dungeon and only then tells the model the ending; it pays the base pay and the reward for a memory according to the ending, doubling the pay for each dungeon entered within 72 hours of the last, takes away what was found in the dungeon and brings the player back to the building. When the player dies, the game ends; in a looping dungeon, when every player has died, time goes back to the start and everyone goes back to their places. If, in a looping dungeon, the player dies while other players live, the model decides in the same reply what becomes of the living, without writing it into the story; if they all die too, the dungeon starts over and the model goes on to write the player waking up; if someone alive reaches an ending, the player checks out. No 「你死了」 (you are dead) notice appears: only the story tells the death. What the model is told when the player dies is `wait` in the dungeon's `loop` data.

Each person carries the dungeon's meters; in 溟神祭, for example, the tea they drink builds up in them. The model records with the `expose` field of `update` who drank a cup or heard the song; the engine adds it up from the data and does not tell the model the number; when someone reaches a step, the result tells only what that step looks like.

The whole state is kept in the chat variable 骇夜. When a reply is regenerated or swiped, the changes its tools made to chat variables can be undone with it; see [Undoing tool changes](/en/agent/undo).

## A dungeon is data

The 5 YAML entries in the worldbook's 资料 folder are the game data: two dungeons, the building, the rules for characters and the vending machine's goods; one more entry, 世界, holds the instructions of the world engine described below. They are all disabled and never reach the prompt; both scripts read the worldbook when the chat opens and parse them into data.

A dungeon has these parts:

| Part | Contents |
|---|---|
| Summary and identity | What kind of place the dungeon is, and who the player is in it; the identity can be written per seat |
| Seats | Whose place the player takes, by gender and surname. In 溟神祭 each car holds a man and a woman, one of them named 徐: a male outsider rides with 徐佳蔚, a female outsider takes 宋丽茹's place, and a player named 徐 is on the 徐 side, in 徐楠's place for a man and 徐娇娇's for a woman; the person replaced is not in that run, the data's mentions of them become the player, and another outsider rides in car 1 |
| Clock | The starting time; a looping dungeon also has its lives, what the player wakes up to when it starts over, and what the model is told when the player dies first |
| Map | Areas and places; each place has a description, exits, doors, a box and a floor on the floor plan, and things to look at; where a thing stands on the plan and its shape, the items kept in it, the clues hidden in it, and what the player can do with it; the map's colours |
| People | Each person's looks, identity, what the player calls them before knowing their name, what they want, their secret, their means, their voice, what they carry, how they react to what, a routine by the clock (a step can set flags, such as a door it opens), the flags the model sets about them, and the parts handed over later |
| Rules | The text of the rules written in the scene, where they can be seen, from which loop they appear, and what is needed to rule on them |
| Items | What the things that can be picked up in the dungeon are, whether they are weapons or a meal; some items are clues themselves |
| Clues, events | The text of each clue and who knows it from the start; events at set times, following a flag or another event, or when the player first reaches a place, which can bring people somewhere; events the model runs |
| Meters | The meters each person carries: what builds them up, and what each step looks like |
| Truth, endings | The story behind the dungeon, in pieces; what sets off each ending and its outcome |
| Memories | The memories endings give: grade, reward, ability and limits |
| Notes on the telling (叙事要点) | The tone and how to write the dungeon; no truth and no way through |

People are written as aims and reactions, not as a timeline of a plot: what someone wants, by what means, and what they do when something happens. The story goes wherever the player takes it.

## The data comes as the story goes

At the start the model gets the front of the dungeon: what kind of place it is, who the player is there, the names on the map, the tone and how to write it, and the place where the player wakes with the people already in play there. The engine hands it the rest of the data when it comes into play, in the result of the tool call that brought it in, in blocks that start with 【资料·……】 (data):

| Data | When the model gets it |
|---|---|
| What a place looks like and what can be looked at there | When the player arrives |
| What a thing looks like, its clues, carved rules | When the player looks at it |
| How to rule on a rule | The first time the player reads it |
| A person's data | When they come into play: in the same place as the player, brought by an event, or when a condition in the data holds |
| A deeper side of a person | When a condition in the data holds; 素霞's reactions to 李诚远, for example, wait until 李诚远 comes into play |
| The truth behind the dungeon | When a condition in the data holds, such as finding certain clues |
| Meters, events the model runs | When a condition in the data holds; those without a condition are handed over at the start |
| Endings | Never in advance: when one is reached, the engine ends the dungeon and the outcome comes in the tool result |

The conditions are written in `reveal` in the YAML: flags set, clues found, rules read, people who came into play, events that happened, places visited, a time reached, or someone's meter reaching a step. The parts of one condition must all hold; in a list, any one of them is enough.

The data handed over stays in the chat history and does not change the start of the prompt, so the cache is not broken. What has been handed over is recorded in the chat variable, and each piece is handed over once; when a reply is regenerated, that record is undone with the other changes and the piece is handed over again next time. The moment's situation says when there is data still to hand over.

The model can play only what it knows: when it does not know the answer, it cannot hint at it to the player. The same goes for the companions: they know the clues found while they were with the player; what the player tells them, the model records with `update`; the moment's situation lists what each companion knows.

Names are handed over the same way. The data gives each person a name the player knows them by, such as 「穿红鞋的女人」 ("the woman in red shoes"); until the player hears or sees the real name, the interface and the model's narration both use it, and the moment's situation notes whose names the player does not know yet. Once the player learns a name, the model records it with `update`, and the interface shows the name from then on.

The data holds only facts that can be seen; what the engine carries out is not written for the model. How many goldfish swim in the tank in 食人魔之夜 is filled into the description by the engine from the lives left; when everyone has died, the result says only that the player wakes up on the sofa again, and the tank has one goldfish fewer. What the goldfish mean, the model does not know and the interface does not show: the player finds out.

## People elsewhere

The card has two models. The one writing the reply is called the narrative engine (叙事引擎) and writes the people and things in front of the player; the people away from the player are run by a second model, the world engine (世界引擎). The world engine is an agent with a conversation of its own, kept out of the chat, which starts with the whole dungeon's data, secrets and truths included. Each time `update` is about to move the clock, the script adds a turn to that conversation before the clock moves and sends a request of its own: the minutes about to pass, the story since the last turn, what the narrative engine recorded in its steps with the results the tools gave, and where everyone is now, what they are doing and what they can hear. The world engine answers with one tool call, what the people elsewhere do in those minutes, and only then does the time pass; the tool replies with what of it was not done and how any attack came out. Its earlier calls and thinking stay in the conversation. The engine changes the state accordingly and tells the narrative engine only what the player perceives: someone coming into or leaving the player's place; who is doing what, and which door opened or closed, in the places the player can see (their own, and those joined to it with no door or an open one); the sounds within earshot. When someone is back with the player, what they went through meanwhile is listed in the moment.

The conversation is kept in the chat variable `骇夜·世界` and starts over in another dungeon; regenerating or deleting a reply takes back its turns too. Compression takes two steps, like the chat's context compression: when the conversation reaches the Summarize size, the world engine writes a summary of what came before, in a request that starts like its last turn and so reads the cache; once the Replace amount more has followed, the summary replaces the turns it covers, and what followed stays as it was.

When the player is dead and other players live, the world engine runs the rest round by round, until everyone is dead or someone reaches an ending; if someone alive reaches an ending, the player does not wake again. When the world engine does not answer, the step goes on as it would.

The world engine's instructions are in the worldbook entry 世界, which can be edited like 玩法 and 文风: under the heading 「## 玩家死后」 what it is told once the player is dead, under 「## 摘要」 how it writes its summary. The 设置 (Settings) window by the minimap controls the world engine: on or off (when off, the people elsewhere only keep their routines), which connection profile it goes through (the one in use by default), which preset it uses, and the two compression thresholds: 生成摘要 (Summarize; 64k tokens by default, 0 for never) and 替换 (Replace; 20k tokens by default, 0 to replace as soon as the summary is written). With a preset, the world engine gets the preset's parameters and its enabled prompts, with its conversation where the chat history goes; the worldbook, character description and persona slots stay empty, since what they hold is written for the narrative engine. The settings are kept in the user's own settings and shared by every chat of the card.

## A prompt laid out for the cache

The prompt cache needs the start of each request to be the same as the last; see [Prompt caching](/en/extensions/prompt-caching). This card splits its content into three layers by how often it changes. Each layer is the output of a macro that 骇夜·引擎 registers, each placed in a constant entry of its own in the worldbook's 提示词 folder:

| Macro | Entry position | Contents | Changes |
|---|---|---|---|
| `{{骇夜角色}}` | Before the character definition | The rules for attributes, checks, wounds, mental pollution and hunger; the player's character and companions | Not after the character is made |
| `{{骇夜导演}}` | After the character definition, right before the chat history | The current dungeon or the building as it is at its start: summary, who the player is, the names on the map, the notes on the telling, and the meters and events handed over from the start, and the people in play | When the dungeon changes |
| `{{骇夜状态}}` | Depth 0 | The moment: time, place, where one can go, who is present, who is in the neighbouring places in sight (no door or an open one), the sounds within earshot, where the companions not present were last seen and what they know, flags, the times of coming events, everyone's condition and belongings, the rules and clues the player knows | Each message the player sends |

The entries 玩法, 工具 and 文风, `{{骇夜角色}}` and the character description come first. All turns in one dungeon share the same start, and only the part at depth 0 differs each time; the data handed over in tool results is in the chat history, after that start. The moment at depth 0 is worked out once, when the player sends a message, and every tool step of the reply uses it; what changes during the reply reaches the model in the tool results.

## How to play, the tools and the style

The card brings no preset. How to play, how to use the tools and how to write are three constant entries in the worldbook's 提示词 folder, before the character definition, so they work with any preset:

- 玩法 (how to play) says that the model is the game's narrative engine: whom the player plays, that the model writes everything else, and that it writes on from what the player entered until that has its outcome; and the principles: the danger is real, the world goes on by itself, only the player decides for their character, clues are given in full and exactly, the truth is pieced together only by the player, no walkthroughs. It also says that the data reaches the model as the story goes and what has not been handed over is not to be written as settled, and that companions know only what they saw, heard or were told.
- 工具 (tools) says which tool is for which situation, that only the tools move time forward, and how to write from the action block in the player's message: in order, and nothing for the player that neither the list nor the text says.
- 文风 (style) sets the person, how to write horror, how dialogue and system notices are written, and that there is no meta talk.

How to write after the player dies is not among them: the tool result of that step carries it; see above.

## The interface

骇夜·界面 draws the interface on myTavern's page, not inside messages. At the top left is a round minimap of the player's room and the places known around it, with the people in the same room as the player; under it are the time, the place, wounds and the balance, and hunger and mental pollution once there are any. A string of buttons along the minimap's edge opens the floating windows; the wheel or a drag slides them along the edge, fading out at both ends and stopping at the last button; the windows can be dragged and keep their place. On a phone, the minimap is folded small at the top left, with the time and place beside it; a tap unfolds it, with every button around it and wounds and the balance below, and another tap, or one anywhere else, folds it again. Windows open one at a time over the chat, down to the action list, and a window opened from another, such as a card from the clues, goes back to it when closed.

| Window | Contents |
|---|---|
| 角色 Character | The player's attributes, specialties, condition, balance and total income, number and room, memory fragments; where the teammates are and how badly hurt, without their attributes; the people met, where and when they were last seen, and what the player noted about them |
| 地图 Map | Nothing but the map. A building is a floor plan seen from above: in the rooms visited, furniture, windows and items are drawn where they are, with their names; the player's room has its light on and the people there stand in it, rooms visited are dimmer, and rooms not yet entered are fog; a building of several floors is seen one floor at a time. The outdoors is terrain seen from above: coast, hills, woods and roads, each road marked with the minutes it takes, places not yet reached in fog, and a building as an area to click into. Every dungeon is drawn the same way; each gives its own floors, furniture and colours. The map is moved by dragging and zoomed with the wheel or two fingers. Clicking a thing, a person, a door or a room opens a popup beside it with what it is and what can be done; another place can be gone to |
| 物品 Items | What the player carries, with what each thing is and where and when it was picked up; use, give, drop |
| 线索 Clues | The text of the rules seen and the clues found, where and when found, which companions know them; can be filtered by place |
| 设置 Settings | The world engine's on/off switch, connection, preset and the two compression thresholds |
| 记录 Record | What happened, grouped by dungeon: places reached, people met, clues, things gained and lost, events, checks with their dice and modifiers, wounds and deaths, endings; can be narrowed to checks, clues or events; a dungeon is named only as an audit or game dungeon until it is cleared; the past dungeons come last |

When there is a new clue, rule, item or person, a red dot appears on the button and a note slides out under the minimap. Until the player knows a person's name, the windows use the name the player knows them by. While the model writes a reply, the interface stays as it was when the reply began and updates when it is done, so a move, a wound or a death the tools record on the way does not show before the story tells it.

![The minimap and the map window: the player is in the living room, the things there are followed by what can be done, and two actions wait in the action list above the input box](/screenshots/zh/example-card-panel.jpg)

Everything on the map is an entity: furniture and fixtures, items and people. Items lie on or in other entities, like the knives on the cutting board or the clipping in the drawer, and each item says whether it can be picked up (the phone cannot). Before the player has looked at an entity, all it offers is 「查看」 (look): looking is an action for the model, and only then does the entity have a card. The card shows what it looks like, the details this character can make out, what lies on and in it, and what can be done with it: pick it up, put it down, use it, open it, dial… Details and actions can carry conditions, such as a high enough attribute, a specialty or something carried, and show only when they hold. A closed thing (a drawer, a cupboard) has to be opened first before what is inside appears on the map. The cards of things like the clipping, the diary or the watch show how they really look. Clicking an entity on the map, in the item window or where a clue came from opens the same card.

An action clicked in a window does not happen at once: it goes into the action list above the input box, such as 「去客厅」 (go to the living room), 「查看桌子」 (look at the table), 「对大个子说：『别出声』」 (say to the big guy: "quiet") or 「把尖刀给大个子」 (give the knife to the big guy). On sending, the actions are added to the player's message in order, as an `<行动>` block for the model; the input box can hold more, or be left empty. The model writes them as what the player does this turn, and whether they work is decided by the model and the tools as usual. In the chat, the block shows as a row of tags under the message.

The vending machine is in the player's own room: **购买** (buy) on its card opens its goods in a window. Buying does not wait for the model: the interface calls the same engine directly, takes the money and puts the goods on the player, then adds a ticked entry 「在售卖机买了……」 (bought … from the vending machine) to the action list, which tells the model on the next send. Making the character is done by the engine directly too. With myTavern's `recordChanges`, the interface records these changes on the chat's last message, so regenerating or deleting that message undoes them along with the tools' changes.

The telephone has its own window too: **拨号** (dial) on the phone's card opens a push-button phone. The player dials the number themselves; **拨出** (dial) puts 「拿起座机拨打……」 on the action list. Which number to call is for the player to find in the clues.

The clipping has the number circled in red, the diary is scrawled in red ink, the watch opens on a wedding photo and an engraving. The carving under the sofa is too dark to see: **摸刻痕** (feel the carving) opens the boards, and running the pointer over them brings the letters up bit by bit. What the player can hear is drawn on the map: ripples spread from the room a sound comes from, labelled with what it is, not who makes it. A sound that goes on (chopping, a radio) belongs to whoever makes it; one heard once (a door shutting, footsteps) is marked by the model in an update with where it came from, and fades after two minutes.

When a dungeon ends, a settlement notice in red on black paper appears; when the player dies, the check-out screen (退房) appears.

## Building on it

The card's source is in `examples/haiye/` in the myTavern repository, laid out like Lyra's: `characters/骇夜/` holds the card's fields and greeting, `worldbooks/骇夜/` the worldbook's entries, and `src/` the source of the two scripts. After a change, run `npx tsx examples/haiye/build.ts` to write the card into `dist/`; with `--install`, it goes straight into this machine's data folder.

- **Add a dungeon.** Write a `副本·name.yaml` in the 资料 folder in the same format, and add its id to `games.next` in `大楼.yaml`; the next time the player takes the elevator, they enter it. In an imported card you can also add the entry to the worldbook directly, with no build.
- **Change goods and prices.** Edit `售卖机.yaml`.
- **Change the rules.** The rules for checks, pay, hunger and loops are in `src/engine.ts`, and the text that explains them is in `角色.yaml` and the entry 工具 in the 提示词 folder; change both together.
- **Change the genre.** The structure of engine, tools, three layers of macros and interface is not tied to this world: maps, clocks, routines, events and endings suit any story built on places and time. You can ask Lyra to read this card and write a card in another genre with the same structure; see [Writing and editing cards with Lyra](/en/lyra/writing-cards).

## About the adaptation

The card's world is adapted from the Fanqie web novel 《请活到天明时分》 (first titled 《骇夜：我在恐怖游戏里暴富》, by 阿一不是阿二). The card uses only its setting: the building's rules, the dungeons' places, rules, people and their secrets. It does not contain the course of the novel's plot, and what you play is a different story. The card is for learning and sharing only, not for commercial use.
