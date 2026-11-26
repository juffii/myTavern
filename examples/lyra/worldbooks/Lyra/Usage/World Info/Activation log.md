---
strategy:
  type: selective
---
Purpose: why an entry did or did not activate; test scans

Every time a generation scans the worldbooks (tool steps excepted), myTavern records for each entry whether it activated and why. The records are kept in memory only, for the last 20 scans of the current chat, and are cleared when another chat is opened or the page reloads.

## Reading the log

An entry's settings have an Activation log section listing the last 10 scans, newest first. For a scan in which the entry activated, the log says how: it was constant, a keyword matched, it was sticky, a template's @@activate made it constant, a script activated it, an extension added it, or it was carried over from the turn's first scan. For a keyword match, the log also shows which keyword matched, where it was found (the latest message, the nth message from the end, a character card field, a recursion pass, or text an extension injected for scanning) and the text around it.

For a scan in which the entry did not activate, the log gives the reason: no keyword matched (and how many messages were scanned), the optional filter failed, it lost to another entry in its inclusion group (and to which), the probability roll failed, the budget was full, it was cooling down or delayed, or a character or generation-type filter, or an extension, excluded it.

The worldbook list's "Last scan" column shows each entry's result in the most recent scan and can be sorted by.

## Testing without sending

Try scan scans the current chat as the next message would, without sending anything and without changing any state: sticky and cooldown counters do not advance, and the turn's earlier keyword activations are not reused.

## Within one turn

Swipes, regeneration and tool steps reuse the keyword activations of the turn's first scan (Usage/Prompts/How the prompt is assembled.md). The log then says the entry was carried over from the turn's first scan, or that it did not activate in that first scan.
