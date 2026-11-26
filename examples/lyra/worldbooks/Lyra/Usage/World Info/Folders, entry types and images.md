---
strategy:
  type: selective
---
Purpose: the World Info panel, folders, entry types by extension, picture entries, importing files

myTavern's World Info panel works like a file manager. Worldbooks are like drives, folders organize the entries in them, an entry's title works like a file name whose extension gives its type, and entries can hold pictures.

## The World Info panel

The tree on the left lists every worldbook and its folders, and the right side lists the contents of the folder that is open. Clicking a column title sorts the list, and double-clicking opens a folder or an entry, whose settings then take the list's place.

A click selects an entry, and Ctrl or Shift selects several. Dragging moves them onto a folder, a node in the tree, or a part of the address bar; holding Ctrl while dragging copies instead, and dropping onto another book moves the entries between books. When the list is sorted by the # column, entries can also be dragged between other entries to change their order. Cut, copy, paste, F2 to rename, Delete, and the right-click menu work as in a file manager, and an entry's Folder field accepts a folder path directly.

On touch screens, a tap opens a book, folder or entry. A long press selects the row and opens the menu, further taps add or remove rows, and Done ends the selection. Dragging is not available there, so entries are moved with cut and paste.

## Folders

An entry's folder path, such as Places/Towns, is stored in its mytavern.folder field. Folders only organize entries: activation, order and where entries go in the prompt ignore them. A folder exists as long as it holds entries and disappears with its last one. Folders sort by their first entry.

## Entry types

An entry's title can end in an extension that tells what its content is, just like a file name: Rules.md, Schema.json, State.yaml, Panel.html or Format.xml. Without one of these extensions the entry is plain text. The type only describes the content; activation and sending treat every type as text. Renaming an entry changes its type.

## Picture entries

An entry whose title ends in .png, .jpg, .webp or .gif is a picture entry. The picture is stored in the entry itself (mytavern.image), so it travels with the worldbook and with exported character cards, and the entry's content is the picture's caption.

Picture entries activate like any other entry. Once active, the picture is attached to a user message at the entry's place, with the caption as that message's text (or the title when there is no caption). Selective picture entries go after the latest user message, and constant ones at their in-chat depth. The picture itself is sent only when the preset's "Send inline media" is on and the model accepts images; otherwise only the caption is sent.

Opening a picture entry shows the picture, and it can be replaced or downloaded there.

## Importing files

Import files in the panel, or dropping files onto it, turns files into entries: pictures become picture entries, and text files become entries of the matching type.
