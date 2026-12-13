# The example card Haiye

<script setup>
import { withBase } from 'vitepress'
</script>

Haiye (《骇夜》, "the horror night") is myTavern's example character card: a horror card about rule-bound dungeons, in the "infinite flow" genre. It is complete and playable, made to show how agent-style roleplay is done: the rules of the game live in a script, and the model moves time forward, moves around, looks at things and makes checks with tools while it writes; a dungeon is structured data, with a map, a clock, people who follow routines and timed events; the prompt is laid out for the cache; the interface and the tools share one state.

The player falls asleep one night and wakes up on a stranger's sofa: the qualifying dungeon "The Night of the Cannibal" (【食人魔之夜】). Those who survive become residents of Building 7 of Xingfu Estate, a tower with no way out where it is always night. They buy food from the vending machine and take the elevator to the next dungeon, "The Rite of the Dark Sea" (【溟神祭】). Once the dungeons in the data have been played, the game master improvises new ones. The card's text is in Chinese.

## What it shows

| Practice | In this card |
|---|---|
| The rules are in an engine, not in the prompt | Time, routes, locked doors, routines, events, wounds, hunger, loops and pay are all worked out by the engine in a script; the model decides what to do and how to write it |
| A reply is a flow | The model first moves time forward or moves with a tool, gets back what the new place looks like, the events that fell due and what happened to people, and then writes from that |
| A dungeon is data | Each dungeon is one YAML entry: map, clock, rules, people's aims and reactions, clues, events, the truth behind it, endings, memories |
| The data comes as the story goes | At the start the model knows only what kind of place the dungeon is; places, people, the truth and the endings reach it in tool results when they come into play |
| Only facts | What the engine carries out is not explained to the model: how many goldfish swim in the tank is written in the description, and what the goldfish mean is for the player to find out |
| The world goes on by itself | People move by their routines and timed events happen on time; if the player does nothing, the dungeon still moves on |
| Few, general tools | Four tools: check, update, lookup, ask; none is written for one dungeon |
| The start of the prompt does not change | Fixed rules and people come first; the current dungeon as it is at its start sits just before the chat history and changes only with the dungeon; data handed over later stays in the chat history; the moment's situation is at depth 0 |
| The interface and the tools share the state | The minimap, the floating windows and the vending machine read and write the chat variable the tools write; actions picked in the interface go into an action list and reach the model with the player's message; purchases are made by the engine directly, and are undone with a regenerate as well |

## Downloading and importing

| File | Contents |
|---|---|
| <a :href="withBase('/examples/haiye/骇夜.json')" download>骇夜.json</a> | The character card, with the worldbook 骇夜, two Tavern Helper scripts and five scoped regexes embedded |
| <a :href="withBase('/examples/haiye/骇夜·主持.json')" download>骇夜·主持.json</a> | The preset that goes with it |

Before using it you need:

- The Tavern Helper extension installed; see [Tavern Helper and Prompt Template](/en/extensions/tavern-helper).
- A connection and model that can call tools, and **Tool calling** in the **Agent** panel set to something other than **Off**; see [The chat as an agent session](/en/agent/overview). The card is written for models of Claude's class; weaker models often forget to call the tools.

To import:

1. In the character list, click **Import Character from File** and choose `骇夜.json`. After the import, myTavern asks whether to import the embedded worldbook as a worldbook of its own and link it to the character; choose to import it.
2. In **AI Response Configuration**, import `骇夜·主持.json` and select it. The preset is named after the file.
3. Open the character. myTavern asks whether to allow the card's embedded regex scripts; allow them. Tavern Helper asks whether the card's scripts may run; allow it.

The first message is the opening page. You can play the ready-made character 邵澜, or make your own: write a name, gender, age, looks and what they were doing before, pick an occupation and one or two specialties (each occupation offers two, or write your own) and spread 8 points over five attributes (体魄 body, 身手 agility, 感知 perception, 智力 intellect, 心志 nerve), at most 3 on one. When you click **开始** (Start), the opening page sends 「（开始游戏）」 ("start the game") for the player and deletes itself from the chat, and the model writes from the moment the player wakes up.

![The opening page in the first message: a character of one's own, a nurse, with specialties and attributes chosen](/screenshots/zh/example-card-create.jpg)

The model usually asks for several steps in one reply. Each request to the model is one step, and the limit is **Tool call recursion limit** in the **Agent** panel, 6 by default; if replies often stop halfway, raise it.

## What is in the card

| Part | Contents |
|---|---|
| Character card | The description (the world of 骇夜 and its system's rules), the greeting and the creator's notes; `{{char}}` is the world itself, and the model is the game master |
| Scoped regexes | Five display-only regexes: one shows the placeholder in the greeting as the opening page, four show the action block in the player's messages as tags |
| Worldbook 骇夜 | 8 entries in two folders: in 提示词 (prompt), 3 constant entries each holding one macro; in 资料 (data), 5 disabled YAML entries holding the game data |
| Preset 骇夜·主持 | Three prompts: hosting, tools, style |
| Script 骇夜·引擎 (engine) | The rules engine, the four tools, the three macros and the choice dialog |
| Script 骇夜·界面 (interface) | The minimap and the floating windows, the action list, the vending machine, the settlement notice, the death screen, and what the opening page calls to make the character |

Both scripts are built from source in the repository, in `examples/haiye/src/`; see the end of this page.

## A reply is a flow

In myTavern the model can call tools in the middle of writing a reply and go on after it sees the results; see [The chat as an agent session](/en/agent/overview). This card's play rests on that: only a tool can move time forward.

Take one turn near the start. It is 03:59; the player, in the living room, knocks on the door of the second bedroom and asks quietly how many people are inside. The model's reply goes like this:

1. It calls `update` with `minutes` set to 1: saying a few words takes a minute.
2. The engine moves time to 04:00. A timed event falls due at that minute: a wooden owl springs out of the clock in the corner and calls "the game begins", and the front door clicks. At the same time, people move by their routines: the one in the bathroom goes into the kitchen, and the one outside the door leaves. The engine returns the event's text as the result.
3. The model writes from the result: the owl's call, the click of the door, the water in the bathroom stopping, the companion in the bedroom starting to shake.

The first call of the dungeon already handed the model the living room and the data of three people: the two companions, and 素霞 in the bathroom. So the model knows where the one in the bathroom went; her routine is in her data. The one outside the door has not come into play, and the model does not know who made the door click; like the player, it only hears the click.

![One reply: the model calls update to move one minute forward, the event that fell due comes back with the result, and it goes on writing](/screenshots/zh/example-card-tools.jpg)

## The four tools

The script registers four tools with `registerFunctionTool`; see [Registering AI tools](/en/dev/tools-api).

| Tool | Purpose |
|---|---|
| `update` | Records what changed in this step: moving, time spent, looking at one thing, things gained and used up, changes to people, clues a companion learns, doors and other flags, clues, rules, what someone ate, drank or took in in the dungeon, buying from the vending machine, eating, taking the elevator, endings |
| `check` | 2d6 plus the attribute, a specialty, difficulty and circumstances: 10 or more succeeds, 7 to 9 succeeds at a cost, 6 or less fails. Before rolling, the model writes down what failure costs and what the partial cost is, and the tool carries out the one the roll calls for |
| `lookup` | Read only. The data already handed to the model: the names and ways of the whole map, every detail of a place visited, the data of people who have come into play and how they are now, the rules and clues the player knows, the vending machine's prices. What has not been handed over cannot be looked up |
| `ask` | Opens a dialog with options so the player makes a key choice themselves; once they have chosen, the model goes on writing |

The fields of `update` are carried out in a fixed order: first the outcome of the action (flags and changes to people), then moving, then the time spent, and last looking, taking, buying and endings. For a move, the engine finds the shortest way on the map and adds the time it takes; when a door is locked, a floor's gate needs more income or there is no way, that part is refused, and the result says why in a line starting with 【未执行】 (not done), from which the model goes on.

When time moves forward, the engine does three things in turn: it reports the events that fall due, in time order; it moves people by their routines; it lets hunger grow. When a dungeon ends, the engine pays the base pay and the reward for a memory according to the ending, doubling the pay for each dungeon entered within 72 hours of the last, takes away what was found in the dungeon and brings the player back to the building. When the player dies, the game ends; in a looping dungeon, when every player has died, time goes back to the start and everyone goes back to their places, and the result tells only what the player sees on waking up again.

Each person carries the dungeon's meters; in 溟神祭, for example, the tea they drink builds up in them. The model records with the `expose` field of `update` who drank a cup or heard the song; the engine adds it up from the data and does not tell the model the number; when someone reaches a step, the result tells only what that step looks like.

The whole state is kept in the chat variable 骇夜. When a reply is regenerated or swiped, the changes its tools made to chat variables can be undone with it; see [Undoing tool changes](/en/agent/undo).

## A dungeon is data

The 5 entries in the worldbook's 资料 folder are the game data: two dungeons, the building, the rules for characters and the vending machine's goods. They are disabled, named with `.yaml` at the end and written in YAML, and never reach the prompt; both scripts read the worldbook when the chat opens and parse them into data.

A dungeon has these parts:

| Part | Contents |
|---|---|
| Summary and identity | What kind of place the dungeon is, and who the player is in it |
| Clock | The starting time; a looping dungeon also has its lives and what the player wakes up to when it starts over |
| Map | Areas and places; each place has a description, exits, doors, a box on the floor plan and things to look at; the items kept in a thing, the clues hidden in it, and what the player can do with it |
| People | Each person's looks, identity, what the player calls them before knowing their name, what they want, their secret, their means, their voice, how they react to what, a routine by the clock, the flags the game master sets about them, and the parts handed over later |
| Rules | The text of the rules written in the scene, where they can be seen, from which loop they appear, and what is needed to rule on them |
| Items | What the things that can be picked up in the dungeon are, whether they are weapons or a meal; some items are clues themselves |
| Clues, events | The text of each clue and who knows it from the start; events at set times or following a flag or another event, which can bring people somewhere; events the game master runs |
| Meters | The meters each person carries: what builds them up, and what each step looks like |
| Truth, endings | The story behind the dungeon, in pieces; each ending's condition and outcome |
| Memories | The memories endings give: grade, reward, ability and limits |
| Notes for the game master | The tone and how to run the dungeon; no truth and no way through |

People are written as aims and reactions, not as a timeline of a plot: what someone wants, by what means, and what they do when something happens. The story goes wherever the player takes it.

## The data comes as the story goes

At the start the model gets only the front of the dungeon: what kind of place it is, who the player is there, the names on the map, the tone and how to run it. The engine hands it the rest of the data when it comes into play, in the result of the tool call that brought it in, in blocks that start with 【主持资料·……】 (game master's data):

| Data | When the model gets it |
|---|---|
| What a place looks like and what can be looked at there | When the player arrives |
| What a thing looks like, its clues, carved rules | When the player looks at it |
| How to rule on a rule | The first time the player reads it |
| A person's data | When they come into play: in the same place as the player, brought by an event, or when a condition in the data holds |
| A deeper side of a person | When a condition in the data holds; 素霞's reactions to 李诚远, for example, wait until 李诚远 comes into play |
| The truth behind the dungeon | When a condition in the data holds, such as finding certain clues |
| Endings, meters, events the game master runs | When a condition in the data holds; 再见素霞 is handed over only once 李诚远 is held, for example. Those without a condition are handed over at the start |

The conditions are written in `reveal` in the YAML: flags set, clues found, rules read, people who came into play, events that happened, places visited, a time reached, or someone's meter reaching a step. The parts of one condition must all hold; in a list, any one of them is enough.

The data handed over stays in the chat history and does not change the start of the prompt, so the cache is not broken. What has been handed over is recorded in the chat variable, and each piece is handed over once; when a reply is regenerated, that record is undone with the other changes and the piece is handed over again next time. The moment's situation says when there is data still to hand over.

The model can play only what it knows: when it does not know the answer, it cannot hint at it to the player. The same goes for the companions: they know the clues found while they were with the player; what the player tells them, the model records with `update`; the moment's situation lists what each companion knows.

Names are handed over the same way. The data gives each person a name the player knows them by, such as 「厨房里的女人」 ("the woman in the kitchen"); until the player hears or sees the real name, the interface and the model's narration both use it, and the moment's situation notes whose names the player does not know yet. Once the player learns a name, the model records it with `update`, and the interface shows the name from then on.

The data holds only facts that can be seen; what the engine carries out is not written for the model. How many goldfish swim in the tank in 食人魔之夜 is filled into the description by the engine from the lives left; when everyone has died, the result says only that the player wakes up on the sofa again, and the tank has one goldfish fewer. What the goldfish mean, the model does not know and the interface does not show: the player finds out.

## A prompt laid out for the cache

The prompt cache needs the start of each request to be the same as the last; see [Prompt caching](/en/extensions/prompt-caching). This card splits its content into three layers by how often it changes. Each layer is the output of a macro that 骇夜·引擎 registers, placed in one of the three constant entries in the worldbook's 提示词 folder:

| Macro | Entry position | Contents | Changes |
|---|---|---|---|
| `{{骇夜角色}}` | Before the character definition | The rules for attributes, checks, wounds, mental pollution and hunger; the player's character and companions | Not after the character is made |
| `{{骇夜导演}}` | After the character definition, right before the chat history | The current dungeon or the building as it is at its start: summary, who the player is, the names on the map, notes for the game master, and the endings, meters and events handed over from the start | When the dungeon changes |
| `{{骇夜状态}}` | Depth 0 | The moment: time, place, where one can go, who is present, what the people next door and in this part are doing, where the companions are and what they know, flags, the times of coming events, everyone's condition and belongings, the rules and clues the player knows | Every request |

The preset's three prompts and the character description come first. All turns in one dungeon share the same start, and only the part at depth 0 differs each time; the data handed over in tool results is in the chat history, after that start. Every step of a tool loop builds the prompt again, so after a tool call the model sees the new moment.

## The preset

The preset 骇夜·主持 is written for these tools:

- 主持 (hosting) gives the model its role and the principles of hosting: the horror is fair, the world goes on by itself, the player controls only their own character, clues are given in full and exactly, the truth is pieced together only by the player, no walkthroughs. It also says that the data reaches the model as the story goes and what has not been handed over is not to be written as settled, and that companions know only what they saw, heard or were told.
- 工具 (tools) says which tool is for which situation, that only the tools move time forward, and how to write from the action block in the player's message: in order, and nothing for the player that neither the list nor the text says.
- 文风 (style) sets the person, how to write horror, the length of a reply and where to stop.

The reasoning effort is set to low.

## The interface

骇夜·界面 draws the interface on myTavern's page, not inside messages. At the top left is a round minimap of the player's room and the places known around it, with the people in the same room as the player; under it are the time, the place, wounds and the balance, and hunger and mental pollution once there are any. Five buttons around the minimap open five floating windows, which can be dragged and keep their place; on a narrow screen, a window opens from the bottom.

| Window | Contents |
|---|---|
| 角色 Character | The player's attributes, specialties, condition, balance and total income, number and room, memory fragments; where the teammates are and how badly hurt, without their attributes; the people met, where and when they were last seen, and what the player noted about them |
| 地图 Map | A floor plan of the current area; click a room for its details. The player's room lists the people there, the things to look at, the hiding places and the doors, each followed by what can be done with it; another room can be gone to, and for a room already visited, its things can be queued too |
| 物品 Items | What the player carries, with what each thing is and where and when it was picked up; use, give, drop |
| 线索 Clues | The text of the rules seen and the clues found, where and when found, which companions know them; can be filtered by place |
| 记录 Record | What happened, grouped by dungeon: places reached, people met, clues, things gained and lost, events, checks with their dice, wounds and deaths, endings; can be narrowed to checks, clues or events; the past dungeons come last |

When there is a new clue, rule, item or person, a red dot appears on the button and a note slides out under the minimap. Until the player knows a person's name, the windows use the name the player knows them by.

![The minimap and the map window: the player is in the living room, the things there are followed by what can be done, and two actions wait in the action list above the input box](/screenshots/zh/example-card-panel.jpg)

An action clicked in a window does not happen at once: it goes into the action list above the input box, such as 「去客厅」 (go to the living room), 「查看桌子」 (look at the table), 「对大个子说：『别出声』」 (say to the big guy: "quiet") or 「把尖刀给大个子」 (give the knife to the big guy). On sending, the actions are added to the player's message in order, as an `<行动>` block for the model; the input box can hold more, or be left empty. The model writes them as what the player does this turn, and whether they work is decided by the model and the tools as usual. In the chat, the block shows as a row of tags under the message.

The vending machine is in the player's own room: click **打开** (open) next to it on the map and its goods open in a window. Buying does not wait for the model: the interface calls the same engine directly, takes the money and puts the goods on the player, then adds a ticked entry 「在售卖机买了……」 (bought … from the vending machine) to the action list, which tells the model on the next send. Making the character is done by the engine directly too. With myTavern's `recordChanges`, the interface records these changes on the chat's last message, so regenerating or deleting that message undoes them along with the tools' changes.

When a dungeon ends, a settlement notice in red on black paper appears; when the player dies, the check-out screen (退房) appears, with a way to start the dungeon over from its entrance.

## Building on it

The card's source is in `examples/haiye/` in the myTavern repository, laid out like Lyra's: `characters/骇夜/` holds the card's fields and greeting, `worldbooks/骇夜/` the worldbook's entries, `presets/骇夜·主持/` the preset's prompts, and `src/` the source of the two scripts. After a change, run `npx tsx examples/haiye/build.ts` to write the card and the preset into `dist/`; with `--install`, they go straight into this machine's data folder.

- **Add a dungeon.** Write a `副本·name.yaml` in the 资料 folder in the same format, and add its id to `games.next` in `大楼.yaml`; the next time the player takes the elevator, they enter it. In an imported card you can also add the entry to the worldbook directly, with no build.
- **Change goods and prices.** Edit `售卖机.yaml`.
- **Change the rules.** The rules for checks, pay, hunger and loops are in `src/engine.ts`, and the text that explains them is in `角色.yaml` and the preset; change both together.
- **Change the genre.** The structure of engine, tools, three layers of macros and interface is not tied to this world: maps, clocks, routines, events and endings suit any story built on places and time. You can ask Lyra to read this card and write a card in another genre with the same structure; see [Writing and editing cards with Lyra](/en/lyra/writing-cards).

## About the adaptation

The card's world is adapted from the Fanqie web novel 《请活到天明时分》 (first titled 《骇夜：我在恐怖游戏里暴富》, by 阿一不是阿二). The card uses only its setting: the building's rules, the dungeons' places, rules, people and their secrets. It does not contain the course of the novel's plot, and what you play is a different story. The card is for learning and sharing only, not for commercial use.
