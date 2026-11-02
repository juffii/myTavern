---
strategy:
  type: selective
---
Purpose: Making UIs that look good and work well: settle the visual direction first, build colors and type sizes with CSS variables, information hierarchy, phones, light and dark themes, motion and performance; style references by genre.

[Direction before code]
Agree with the author (or propose and have them confirm):
- A few style keywords (such as "ink wash, empty space, gold lines", "hologram, neon, scan lines", "journal, stickers, round corners").
- The main and accent colors; dark or light; whether it blends transparently into the chat background.
- Information priority: what the player must see at a glance, and what can fold away.
All of a card's UIs (status bar, opening page, choices, panels) share one style, so it reads as one work.

[A system of CSS variables]
```css
.xx {
  --bg: rgba(18, 20, 28, .88);
  --panel: rgba(255, 255, 255, .04);
  --line: rgba(199, 161, 92, .35);
  --text: #ece6d8;
  --muted: #9a927f;
  --accent: #c7a15c;
  --danger: #c0504d;
  --radius: 10px;
  --gap: 8px;
  --fs: 14px;
  font-size: var(--fs);
  color: var(--text);
}
```
Take every color, radius and gap from the variables, so restyling changes one place.

[Information hierarchy]
- The title row: the most important few facts (name, stage, the core numbers), visible even folded.
- The body: grouped cards or tabs, each group with a small heading.
- Secondary information folds (details/summary or click to open), with the most viewed group open by default.
- Numbers as a progress bar plus the number; states as colored tags; lists (items, skills) as a grid or a compact list.
- Enough text contrast; no big blocks of text.

[Phones (required)]
- 100% width with no horizontal scrolling; check the layout at 360px (grids with repeat(auto-fill, minmax(140px, 1fr))). Measure it with mt-eval rather than guessing (see Tools/Shell and workspace.md).
- Tap targets at least 36px high; phones have no hover, so information must not appear only on hover.
- Font sizes no smaller than 12px; long names may wrap (word-break).
- No vh, fixed heights or whole-UI position: absolute (see UI/Frontend basics.md).

[Light and dark]
The chat may use a light or dark theme. Two ways:
- the UI brings its own background (card style), clear under any theme;
- or a transparent background with text color following the theme: color: inherit, with semi-transparent borders and accents.
Give the light theme its own variable values with @media (prefers-color-scheme: light).

[Motion]
- Only when state changes: a progress bar easing when a number changes, a new event fading in.
- 150–400ms; no constant blinking or spinning (distracting, and it drains batteries).
- Respect prefers-reduced-motion.

[Performance]
- Every message gets a status bar iframe: render only the last few with the regex's max_depth.
- External fonts and images slow loading: at most one linked font; compress and lazy-load images.
- Refresh on a timer at intervals of 2 seconds or more, re-rendering only when the data changed.

[Style references by genre]
| Genre | Direction |
|---|---|
| Xianxia, ancient China | dark base, gold/vermilion accents, serif or calligraphic titles, thin frames, seal motifs |
| Sci-fi, cyberpunk | blue-black, cyan/magenta neon, monospace numbers, scan lines, hexagons |
| School, everyday | light, round corners, journal stickers, soft macaron colors |
| Magical girls | pink-purple gradients, star sparkles, hearts, rounded fonts |
| Horror, mystery | desaturated, dark red, noise, asymmetry, typewriter fonts |
| Western fantasy | parchment, dark brown and gold, crests, serif fonts |
