---
strategy:
  type: selective
---
Purpose: Images in cards: portraits, CG illustrations, galleries and collections; where images go, having the AI output image tags, regexes rendering image cards, unlock records.

[Where images go]
- An image host, or GitHub + jsDelivr (https://testingcf.jsdelivr.net/gh/<user>/<repo>/<path>): publicly reachable and stable.
- Do not stuff large images into the card as data: URIs (the card becomes huge, and every message UI loads them again).
- Name them by a pattern (character/scene/number.webp) so code and the AI can build the address; compress as webp.

[Letting the AI choose illustrations]
1. Give the AI a list of images (an entry on demand, or EJS outputting by the current character), one line each: number, character, scene description.
2. The output format: after a fitting paragraph, output <pic>character/scene/number</pic>, at most one or two per turn.
3. A regex (destination display) replaces <pic>…</pic> with the image; another (destination prompt) removes it from the history.
```
---
find_regex: '/<pic>([^/<]+)\/([^/<]+)\/(\d+)<\/pic>/g'
source: { ai_output: true }
destination: { display: true, prompt: false }
max_depth: 8
---
<img src="https://testingcf.jsdelivr.net/gh/作者/仓库/cg/$1/$2/$3.webp" style="max-width:100%;border-radius:8px" loading="lazy">
```
(Showing only an image needs no code-block UI; plain HTML is enough. For a folding image card or a placeholder when loading fails, use a code-block UI.)
4. The AI may make up combinations that are not in the list: hide images that fail to load (onerror), or match only valid formats in the regex.

[Portraits that change with state]
A status bar picks the portrait by variables (character, mood, clothes): keep a lookup table in the UI code, falling back to the default portrait. myTavern's character expressions can also switch portraits by label (see myTavern/Extensions and expressions.md).

[Galleries and collections]
- Unlock records go in variables ($已解锁CG: { number: the message it was unlocked at }), or in chat variables (which do not roll back with deleted messages — by what the design needs).
- A script scans the latest message for <pic> tags after every reply and records unlocks.
- The gallery UI (a floating panel) shows thumbnails grouped by character, with silhouettes for locked ones.

[Watch for]
- NSFW images need the player's setting in mind: offer a switch (a variable or a setting) that turns off the illustration entries and regexes.
- Dead external image links "break" the card: state the image source in the creator notes, with a backup address or how to turn it off.
