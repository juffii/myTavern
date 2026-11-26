---
strategy:
  type: selective
---
Purpose: regex scopes and order, a regex's settings, display or prompt only, depths, regex presets, the debugger

The Regex extension finds text with regular expressions and replaces it, in messages, in what is sent to the AI, or both. It is used to hide or reformat parts of replies, to tidy input, and to turn tagged text into something else for display. Regexes are edited under Extensions → Regex.

## Scopes and order

Each regex belongs to one of three scopes. Global regexes apply in every chat. Preset regexes are stored in the AI Response Configuration preset and apply while that preset is in use. Scoped regexes are stored in a character card and apply in its chats once they are allowed: opening a character card that carries regexes asks whether to allow them, and the choice can be changed later in the Regex panel.

Regexes run in the order global, preset, scoped, and within a scope in list order, which is changed by dragging. Regex presets save which regexes are enabled so that the same selection can be applied again later. Regexes can be imported from and exported to JSON, and Bulk Edit enables, disables, moves or deletes several at once.

## Finding and replacing

Find Regex is written /expression/flags, with flags such as g (every match), i (ignore case), s (. matches line breaks) and m (multiline). A bare expression without slashes replaces only the first match. "Macros in Find Regex" decides whether macros in the expression are expanded, and if so whether their values are escaped first.

Replace With may refer to the whole match as {{match}} or $0, to groups as $1, $2 and $<name>, and may use macros; $$ is a literal dollar sign. An empty replacement deletes what matched. Trim Out lists text, one item per line, removed from each match before it is replaced.

## Where a regex applies

Affects chooses which text the regex runs on: User Input, AI Output, Slash Commands, World Info or Reasoning. Run On Edit also runs it when a message is edited.

Two switches decide what is changed. With Only Format Display, only what the chat shows changes; the saved message and the prompt stay as they are. With Only Format Prompt, only what is sent to the AI changes, which is also the text worldbooks scan; the chat shows the original. With neither switch, the message's saved text itself is changed when the message is sent or received. With both, display and prompt change but the saved text does not.

Min Depth and Max Depth limit a regex to messages in a range of depths, where 0 is the latest message; empty or -1 means no limit. The limits apply to display and prompt changes.

## The debugger

The Regex debugger runs the active regexes on test text for a chosen placement and depth. It shows the result of each stage (global, preset, scoped) and of each regex in it, and then the final text. Regexes can be left out of a test without changing them, and "Simulate editing a message" tests Run On Edit.

## For scripts

Tavern Helper's getTavernRegexes, replaceTavernRegexes and formatAsTavernRegexedString read, change and apply regexes (Extensions/Tavern Helper/Regexes.md).
