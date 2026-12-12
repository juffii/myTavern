---
strategy:
  type: selective
---
Purpose: file attachments, the Data Bank's scopes and file types, how documents reach the AI, /db commands

There are two ways to give the AI documents. A file attached to a message is sent along with that one message. The Data Bank keeps documents that can be retrieved whenever they are relevant, through Vector Storage.

## Attaching a file to a message

The attach button beside the input box, also in the wand menu, attaches a file to the message about to be sent. When the reply is generated, the file's text is placed before the message's own text. Attached images are sent as pictures when the preset's "Send inline media" is on and the model accepts images.

## The Data Bank

The Data Bank opens from the wand menu (Open Data Bank) or with /db. Its documents have one of three scopes. Global documents are available in every chat, character documents in that character's chats (they follow the character when it is renamed and are deleted with it), and chat documents only in one chat.

The Data Bank window uploads files, creates text notes, and fetches content from a web page, a YouTube transcript, Fandom or MediaWiki. Documents can be edited, renamed, moved to another scope, disabled and deleted, and the list can be searched, sorted and acted on in bulk.

Plain text is stored as it is, while PDF, HTML (only its main text), Markdown and EPUB are converted to text first. Word, Excel and PowerPoint need SillyTavern's office server plugin (Scripting/Server plugins.md). Executable files and HTML uploads are refused. Files are stored in data/default-user/user/files/.

## How documents reach the AI

The Data Bank itself is never sent. With Vector Storage's "Enabled for files" option, documents are split into chunks and embedded, and before each generation the chunks most similar to the recent messages are inserted into the prompt (Extensions/Vector storage.md).

## Commands

/db opens the Data Bank. /db-list, /db-get, /db-add, /db-update, /db-disable, /db-enable and /db-delete manage documents from STscript. With Vector Storage on, /db-ingest, /db-purge and /db-search work on the embeddings.
