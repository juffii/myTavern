---
strategy:
  type: selective
---
Purpose: Designing the core loop of a card with gameplay: goals, actions, feedback, growth, pressure; turning the loop into stages, variables and entries.

[What a loop is made of]
- Goals: what the player wants (power, a romance, solving a mystery, surviving, running something). Long-term goals + short-term goals.
- Actions: what the player can do each turn, with trade-offs between the choices.
- Feedback: how an action's result shows (narration, number changes, UI hints, events).
- Growth: what accumulates (levels, skills, relationships, reputation, items), and how it changes the experience after.
- Pressure: what pushes the player (a countdown, a threat level, resource drain, enemies growing, events). A loop without pressure soon gets dull.
- Rhythm: tension and rest alternating (fight ↔ recovery, event ↔ everyday).

[On the card]
1. Split the loop into stages, each with: the conditions to enter, what the AI does in this stage, the variable operations allowed, the conditions to leave. The stage goes in a variable (such as 进程.阶段), and EJS sends only the current stage's rules; see Design/Narrative engines.md.
2. Every piece of feedback needs an outlet: number changes in the update rules, stage changes in event entries, important changes shown in the UI.
3. Growth must be visible: levels and stage names in the status bar; newly unlocked content (skills, areas, relationship stages) appearing in the prompt through EJS.
4. Pressure must be controlled: counters (turn counts, cooldowns) and thresholds, not just "create a crisis when fitting" — the AI either never does it or does it every day.

[Questions to check]
- Does the player have a meaningful choice every turn?
- Does turn 50 feel different from turn 5 (growth and change)?
- What makes the player fail or suffer setbacks? How does play continue after failure?
- Does the AI know what to do and not to do in each stage (not suddenly starting everyday life mid-fight, for example)?
- Who is responsible for the numbers and stage changes (the AI, EJS, a script)? Are two sides managing one variable at once and clashing?
