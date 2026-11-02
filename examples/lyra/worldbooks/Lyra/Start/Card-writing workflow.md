---
strategy:
  type: selective
---
Purpose: Read first when asked to "make a card": the whole process from requirements to delivery, which entries to read at each step, and how a large card proceeds over several turns.

[The process]
1. Understand the requirements → 2. design and get the author's agreement → 3. build the skeleton → 4. implement one system at a time → 5. fill in the content → 6. build the UIs → 7. verify and playtest → 8. report and wrap up.
This is the usual order; add or drop steps by the card's size and the author's wishes. A small card (one character, no variables) can do 2–6 in a turn or two; medium and large cards (variables, several systems, dozens of entries or more) go better over several turns.

[1. Understand the requirements]
Read Start/Requirements interview.md, and ask the questions that matter most for this kind of card, all at once. When the author gives you only one sentence, do not start writing: ask first, or offer a plan with default choices for them to change.
Decide details you can reasonably infer (prose style, entry naming, colors) yourself, write them into the plan, and change them if the author disagrees.

[2. Design]
Read Design/Card types and architecture.md and Design/Scale and layering.md; with gameplay systems, also Design/Gameplay loops.md, Design/Numeric systems.md and Design/Narrative engines.md. Write the plan for the author, covering:
- One line: the genre, who the player is, what the core fun is.
- The core loop: what the player does each turn or stage, what moves it forward, what pressure and rewards there are.
- The architecture: what is always present (constant entries), what appears when needed (selective entries), what changes with the state (MVU variables + EJS), what scripts compute, which UIs are needed.
- A draft of the variables: the top-level groups and key fields (not everything at once).
- The entries to write, by category, with rough counts.
- How the game opens, the UIs, the estimated scale, and how many turns it will take.
Use a table or grouped lists so the author sees it at a glance; start once they agree (or change it).

[3. Build the skeleton]
- Create the card (characters/<card>/character.yaml, bound to a worldbook of the same name) and draft the creator notes.
- With MVU, first set up the MVU script, the schema, the initial variables, the variable list, rules and output format, and the three regexes as in MVU/Overview and setup.md, and confirm with check and try_run that the schema parses the initial variables. Once the skeleton works, the rest has somewhere to hang.
- List every task with todo, and update it at the end of each turn.

[4. One system at a time]
Do one system at a time (for example: the stage machine → combat → events → reputation). After each: check → try_run (render EJS entries with several sets of variables) → preview_prompt where needed, to see where and how it sits in the prompt. Keep the interfaces between systems (variable names, event names, tag names) in the design and consistent; when you rename something, find every use with search and change them together.

[5. Fill in the content]
For the many entries of world, places, factions, characters and items, read Worldbooks/Organizing large worldbooks.md and Worldbooks/Writing entries.md; settle naming and order first, then write in batches. For the main characters, read Design/Characterization.md. Check after each batch.

[6. Build the UIs]
Read UI/Frontend basics.md, UI/Visual design.md and the entry for the UI in question. For a large UI, read UI/Organizing large UIs.md and write it in parts (write_file append).

[7. Verify and playtest]
Read Tools/Checking and playtesting.md. At the least:
- check the whole card: no errors;
- preview_prompt one turn's prompt: the right entries are activated, the order is right, EJS renders correctly, the tokens are reasonable;
- playtest 2–3 turns with the author's play preset: the AI's replies follow the format, variables update by the rules, events can fire, UIs render;
- render each UI at phone width with mt-eval and measure it (see Tools/Shell and workspace.md).
Fix what you find and test again. Playtests cost extra requests: test once after a large change, not after every word.

[8. Report and wrap up]
- Report what you did, how you tested it, the results, known problems and suggested next steps; do not paste large blocks of code.
- Write the creator notes: how to play, how to start, the recommended preset and settings, the version.
- Go back over every request the author made in this conversation and confirm each is still met.

[Scale]
How big a card should be is agreed with the author in the plan, by the genre, the gameplay and the author's budget; bigger is not better. When the author points to another card as a reference, look at how its entries are made up with list_files and decide by what this card needs.
Once agreed, what the plan says will be made is what is delivered:
- Do not tick off in todo what is not done; when one turn is not enough, say "continuing next turn" rather than quietly making less to finish in one.
- Report what was actually done and how far it is from the plan (what is done, what is not, the entry counts), not phrases like "fully delivered" or "covers everything".

[Splitting a large card over turns]
A card with hundreds of entries, several systems and UIs cannot be done in one reply, and should not be:
- First turn: requirements and the plan. Second: the skeleton (variables, core rules, the opening). After that, one or two systems or a batch of content per turn, each ending with progress and the next step, and a request for the author to look or play.
- The todo list is the progress across turns: tick items as they are done, and update it when the author changes their requirements.
- The context gets summarized and entries and files read earlier are lost: read them again when needed, and never change files from memory. Put design decisions (the schema, the naming rules) into files (the schema script, entries, the creator notes), not only into the chat.
