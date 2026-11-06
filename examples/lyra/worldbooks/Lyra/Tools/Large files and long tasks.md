---
strategy:
  type: selective
---
Purpose: Writing very long files (UIs and scripts of tens of thousands of characters, many entries) and long tasks over several turns: writing in parts, batches, and carrying on after the context is summarized.

[One output has a limit]
One reply, tool arguments included, can only output so much. A tool call writing tens of thousands of characters of code is easily cut off, and cut-off code is useless as a whole. So:
- Write a file of more than ~15000 characters in parts: the first write_file writes the start (structure, styles), then write_file with append: true adds one part at a time (each a complete function or module), and check at the end.
- Put the boundaries between complete units (a CSS block, a function, a component), never in the middle of a string or a tag.
- Before writing, lay out the file's structure (in your head, or briefly in the reply) and write it in that order, so you do not forget halfway what you defined earlier.

[One tool result has a limit too]
A tool result enters the context at most 20000 characters long (in Chinese, about as many tokens), and stays there for every later request. Past that:
- list_files: over 400 lines, a listing shows one level only — the files there and each folder with its count. List one folder with path, or filter with match; a book of thousands of entries is never listed whole.
- read_file: at most 20000 characters per read, limit or not; the result says where to continue with offset.
- check lists 100 issues, errors first; read_chat shows the messages that fit and says from where to continue.
- Any other result over the limit is saved whole to workspace/tool-results/<tool>-<time>.txt, and you get its start and that path: read the part you need with read_file offset/limit, or grep it with shell.

[Split into several files]
Better than one huge file is often several:
- UIs: one regex per UI (status bar, opening page and choice buttons separately); large data inside a UI (item tables, skill tables, maps) goes into worldbook entries that the UI reads with getWorldbook at runtime.
- Scripts: split by responsibility (schema, game engine, UI control, data) and let them talk through a shared global object; see Tavern Helper/Communication between scripts.md.
- Worldbooks: one entry covers one thing; entries of one kind share a name prefix, which makes list_files match and search easy.

[Writing entries in batches]
When writing dozens of entries of one kind (characters, places, items):
- First settle what each entry covers and how entries are named and ordered, and write one sample for the author to confirm.
- Then write several in one reply with consecutive write_file calls, and check after each batch.
- Make the contents really differ: each entry has details of its own, not just a different name.

[Changing a large file]
- Find the place with search, read that part with read_file offset/limit, and replace exactly with edit_file; do not read the whole file and replace it all to change one spot.
- Make edit_file's old unique enough (include a few lines around it).

[Long tasks over several turns]
- Track progress with todo; look at the list at the start of each turn and mark each item done as soon as it is.
- Write key design decisions into files (comments in the schema script, the creator notes, a disabled "[Design] notes" entry) rather than leaving them only in the chat: the chat gets summarized, files do not.
- After a summary, what you read before is no longer in context: read the files you will change again; when unsure what was decided, look in the files, and if it is not there, ask the author.
- End each turn by reporting progress, the next step, and what the author needs to decide.
