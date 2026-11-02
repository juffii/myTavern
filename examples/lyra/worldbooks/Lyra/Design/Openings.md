---
strategy:
  type: selective
---
Purpose: Designing the opening: which kind of opening, what the greeting must achieve, several openings and character creation flows, setting the starting state.

[What an opening must do]
1. Establish who the player is, where they are, what has happened (without pouring out the whole world at once).
2. Offer a first hook to respond to: a person, a question, a crisis, a choice.
3. Show the prose style, length and output format (the AI imitates the greeting).
4. Set the starting state (MVU cards: the initial variables).
5. Stop where the action passes to the player, without speaking or deciding for them.

[Choosing the kind]
| Kind | For | How |
|---|---|---|
| One greeting | companion cards with a fixed opening | the first message writes the scene directly |
| Several greetings | a handful of fixed openings (different identities, moments, routes) | alternate greetings, each ending with its opening's initial variables; see MVU/Overview and setup.md, on initial variables for different openings |
| An opening page | many combinable options (origin × talent × difficulty) | the greeting holds only a placeholder, a regex turns it into a choosing UI, and once chosen the variables are written and the first message sent; see UI/Opening page.md |
| A character form | players building their own character (name, looks, attribute points, background) | a multi-step form UI producing structured creation data for the AI, which writes the opening from it and completes the variables; see UI/Character creation form.md |
| A custom opening | players who want to describe the opening freely | an input on the opening page, or the player describes it in their first input |
With many greetings (a dozen or more), the first one can be an index page listing every opening and how to switch.

[Writing the greeting]
- Its length is the length you want the AI to keep; the same for person, paragraphing and dialogue format.
- If the card asks for a status bar, variable update or choices every turn, write them into the greeting in that format too (or let the MVU placeholder add them), so the AI knows to output them from the first turn.
- Enter the scene from the first sentence; no "欢迎来到……" (welcome to…) narration (unless it is a game-like guide page).
- Bring information out through the scene and dialogue, not exposition.

[The first turn after the opening]
- The first user message an opening page or character form sends is all the AI has to write the opening from: state the choices made and what the AI must do ("据此写出故事开头，并补全 [AI请填充] 的字段").
- After the first turn this structured message is useless: a regex can stop sending it to the AI from depth 1 on (min_depth: 1, destination prompt), saving tokens.
- A stage variable for character creation (创角阶段 → the real game) can make creation-only rules appear only in the first turn.

[Testing]
playtest each greeting for a turn (greeting set to its number): the initial variables are right, and the AI picks it up.
