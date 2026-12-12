# The example card Guixu

<script setup>
import { withBase } from 'vitepress'
</script>

Guixu (《归墟》) is myTavern's example character card. It is a complete card you can play, made to show how agent-style roleplay is done: a reply is a tool loop in which the model looks things up, makes checks, changes numbers and asks the player to choose while it writes; the prompt is laid out for the cache; a large body of lore is read on demand; the interface and the tools share one set of data.

The genre is "infinite flow": at the moment of death a person is swept into Guixu, becomes a "ferryman" (渡者), and goes through one dungeon after another, completing tasks, earning points and exchanging them for abilities. You can play it as it is, or take it apart to see how each part is written and start your own card from it. The card's text is in Chinese.

## What it shows

| Practice | In this card |
|---|---|
| A reply is a flow, not one finished output | Where the story needs a check, a lookup or a change to a number, the model calls a tool and goes on writing with the result |
| Tools own the state | Health, points, the inventory, companions and tasks are kept in chat variables that only 12 tools read and write; the text has no status block and nothing is parsed out of it with a regex |
| Rules live in the tools | The tools carry out the arithmetic of checks, the prices of exchanges and the settling of a dungeon; the model narrates and decides when to call |
| The start of the prompt does not change | Fixed rules come first, the current state comes after the player's latest message, and entries triggered by keywords are attached after the message that triggered them |
| Lore is read on demand | Dungeon dossiers and exchange catalogs are disabled worldbook entries, outside the prompt; the model looks them up with tools |
| The player chooses in the middle of a reply | A tool opens a dialog with options; once the player has chosen, the model goes on in the same reply |
| The interface and the tools share data | The panel reads the chat variables the tools write, and the model outputs nothing for it |
| The preset is written for the tools | It says which tool is for which situation, and asks for no long plan before each reply |

## Downloading and importing

| File | Contents |
|---|---|
| <a :href="withBase('/examples/guixu/归墟.json')" download>归墟.json</a> | The character card, with the worldbook 归墟 embedded, two Tavern Helper scripts and one regex |
| <a :href="withBase('/examples/guixu/归墟·无限流.json')" download>归墟·无限流.json</a> | The preset that goes with it |

Before using it you need:

- The Tavern Helper extension installed; see [Tavern Helper and Prompt Template](/en/extensions/tavern-helper).
- A connection and model that can call tools, and **Tool calling** in the **Agent** panel set to something other than **Off**; see [The chat as an agent session](/en/agent/overview).

To import:

1. In the character list, click **Import Character from File** and choose `归墟.json`. After the import, myTavern asks whether to import the embedded worldbook as a worldbook of its own and link it to the character; choose to import it.
2. In **AI Response Configuration**, import `归墟·无限流.json` and select it. The preset is named after the file; do not rename it.
3. Open the character. Tavern Helper asks whether the card's scripts may run, and myTavern asks whether its embedded regex may be used; allow both.

The card has two greetings. The first starts a newcomer in the dungeon "The Last Bus" (末班车); the second starts a veteran who has survived it and is resting at the harbor.

The model usually makes several steps in one reply. Each request to the model is one step, up to the tool call recursion limit in the **Agent** panel, 6 by default; raise it if replies often stop midway.

## What the card contains

| Part | Contents |
|---|---|
| Character card | The description, two greetings and creator's notes; the card has no fixed character: `{{char}}` is Guixu itself and the story's narrator |
| Worldbook 归墟 | 24 entries in five folders: 4 always-on rules, 1 live status, 9 places and factions triggered by keywords, 10 disabled entries of reference data |
| Preset 归墟·无限流 | Three prompts (the general rules, the tool protocol, the style) and a short reminder at the end of the chat |
| Script 归墟核心 | The state, 12 tools, a macro that prints the state, and the dialog that asks the player to choose |
| Script 归墟面板 | The panel, "Ferryman's Terminal" (渡者终端) |
| Regex 归墟公告样式 | Shows announcement lines that start with 【归墟】 as styled bars; it changes the display only, not the prompt |

## A reply is a flow

In myTavern the model can call tools while it writes a reply, and goes on writing once it has seen the results; see [The chat as an agent session](/en/agent/overview). The card is built on this.

Take the first turn of the newcomer's start. The player says they first read the notice for passengers on the bus from top to bottom. The model's one reply goes like this:

1. It calls `query_archive` for the dossier of "The Last Bus", to know which of the rules are true.
2. It calls `ask_choice`, which opens three talents for the player to pick one.
3. Once the player has picked, it calls `awaken_talent`; constitution and maximum health change with it.
4. It writes the scene: the passengers start to argue, two of the coins under the seats are missing, the bus is about to stop.

The calls and their results stay in the chat record. Later turns go the same way: at every stop the model calls `dungeon` to advance the time in the dungeon; for an action that needs a check it writes the scene up to the moment the action begins, calls `roll_check`, and writes the outcome as success or failure. The tool rolls the dice, so the model cannot decide the outcome itself.

![The first turn of the newcomer's start: the model looks up the dungeon's dossier, opens a choice of three talents, awakens the chosen one and goes on with the story](/screenshots/zh/example-card-tools.jpg)

## Tools own the state

The script registers 12 tools with `registerFunctionTool`; see [Registering AI tools](/en/dev/tools-api).

| Tool | Purpose |
|---|---|
| `roll_check` | A d100 attribute check for an action whose outcome is uncertain and whose failure costs something; returns the target, the roll and the outcome |
| `roll_dice` | Rolls dice for damage, sanity loss, recovery and random events |
| `update_status` | Changes the ferryman's health, sanity, points, attributes, fragments, conditions and rank |
| `update_inventory` | Adds, removes and changes items |
| `update_skills` | Skills, martial arts, powers and bloodlines learned, improved or lost |
| `update_team` | Companions joining, their state and trust, leaving and dying |
| `dungeon` | The course of a dungeon: entering, advancing the time, revealing and completing tasks, settling at the end |
| `browse_exchange` | Shows the pawnshop's catalog, with prices worked out from the ferryman's current attributes |
| `exchange` | Buys and pawns; takes the points and applies the effect |
| `query_archive` | Looks something up in the archive |
| `ask_choice` | Opens a dialog with options for the player to make an important choice; the model goes on writing after it |
| `awaken_talent` | Awakens a talent for the ferryman |

All state is kept in chat variables, and only the tools read and write it. The story's text carries no status block and no "health -5"; the model does not have to output variables in a fixed format, and the card needs no regex to pick numbers out of the text.

The rules are in the tools, not in the prompt for the model to work out. Settling a dungeon, the tool pays points by the rating, takes back the items that cannot leave the dungeon, and records the companions who died; an exchange without enough points is refused, the tool tells the model why, and the model writes on from that.

When a reply is regenerated or swiped, the changes its tools made to chat variables can be undone with it; see [Undoing tool changes](/en/agent/undo).

## A prompt laid out for the cache

Prompt caching needs each request to start exactly as the last one did; see [Prompt caching](/en/extensions/prompt-caching). The card places its content by whether it changes.

**What never changes comes first.** The preset's three prompts, the character description and four constant entries (the outline of Guixu, the ferrymen's rules, numbers and checks, points and growth) make up the start of the prompt. They hold fixed rules only, and no current value.

**What changes comes last.** The live status is a constant entry too, but its position is depth 0 in the chat history, and its content is one macro, `{{归墟状态}}`. A script registers the macro; at every request it prints the ferryman's current health, sanity, points, dungeon, tasks and companions. It sits after the player's latest message, so nothing before it is affected. The preset's reminder is at depth 0 as well.

**What is needed now and then appears by keyword.** The harbor's places, two squads and one concept are nine selective entries. An activated selective entry is attached after the user message that triggered it, and is not inserted near the start of the prompt; see [World Info](/en/usage/world-info). Recursion is turned off for all of them, as otherwise one entry's text brings in the others and all of them appear at once.

## Lore read on demand

The dossiers of four dungeons, five exchange catalogs and the pool of talents are ten entries in the worldbook's folder 资料库. All of them are disabled, their names end in `.yaml`, and their content is YAML. A disabled entry never enters the prompt.

These entries are for the script to read. It reads the worldbook when the chat opens and parses them into data, and the model asks for them through tools when it needs to: `query_archive` for a dungeon's true and false rules, its truth, its people and its course of events, `browse_exchange` for the catalog. A dossier holds things the player must not learn early; the model looks them up when it has to rule on something, and the rest of the time this text takes no context.

## The preset

The preset 归墟·无限流 is written for these tools:

- "Main Prompt" says who the narrator is, and that this is an interactive novel written together with the player.
- The tool protocol lists which tool is for which situation, and a few rules: numbers change through tools only; no dice results are made up in the text; a tool that answers that it did nothing is called again as it says; a reply ends with story text.
- The style prompt sets the person of the narration, the pace and how a reply ends.
- The reminder is one sentence at depth 0: go on from the player's action, and finish writing after the tool calls.

The preset does not ask the model to write a long plan before each reply, and its reasoning effort is low. Example dialogue is turned off.

## The interface

The lantern with the character 归 at the right edge of the screen and the button 渡者终端 above the input both open the panel. It has five pages: the ferryman (health, sanity, points, fragments, attributes, conditions, talents and skills), tasks, inventory, squad, and a record of the latest checks and changes.

Another script draws the panel, from the same chat variables the tools use. When a tool changes a number, the number on the panel flashes and the amount of the change floats up beside it. The model outputs nothing for the interface.

![The record page of the panel: the outcome of the last two checks and this turn's changes](/screenshots/zh/example-card-panel.jpg)

## Building on it

- **Add a dungeon.** Add a `档案·<dungeon name>.yaml` to the worldbook's folder 资料库 in the same format, and the model can enter it with the `dungeon` tool. A dungeon without a dossier is made up by the model as it goes, and its tasks are managed with the same tools.
- **Change the exchange catalogs.** Edit the prices and effects in the `兑换·…` entries; they apply once the chat is opened again.
- **Change the rules.** The rules of checks, settling and exchanging are in the script 归墟核心; the text that explains them is in the constant entries and in the preset's tool protocol. Change both.
- **Change the genre.** State, tools, an archive and a panel are not tied to infinite flow. You can ask Lyra to read this card and write one in another genre on the same structure; see [Writing and editing cards with Lyra](/en/lyra/writing-cards).

## How the card was written

Lyra wrote the card in a new chat from one request. The request named the genre, asked for the points in the table above, and ended by asking her to play a few turns herself and confirm that the tools are called, that the interface follows, and that the cache is not broken.

She took about 30 minutes and 116 tool calls: she read 14 pages of her own docs, wrote the worldbook, the card, the scripts and the preset, and then played five turns in a tab of her own. Playing showed three problems, which she fixed: selective entries triggering each other in a chain; the dossier of the first dungeon being out of the model's sight; one turn in which the model stopped after its tool calls without finishing the scene. Settling and exchanging are hard to reach in a few turns, so she called those tools directly. For how she plays a card see [Play-testing and checking](/en/lyra/playtesting).

![Lyra reads her own docs first after the request](/screenshots/zh/example-card-lyra.jpg)
