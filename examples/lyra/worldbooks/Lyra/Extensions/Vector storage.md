---
strategy:
  type: selective
---
Purpose: retrieving old messages, files and worldbook entries by similarity; embedding sources; commands

Vector Storage finds text that is similar in meaning to the latest messages and adds it to the prompt. It turns text into embeddings, lists of numbers that capture meaning, and compares them, so it can find relevant passages that share no keywords with the conversation. It is set up under Extensions → Vector Storage and works on three kinds of text.

## Chat messages

With chat vectorization on, the chat's messages are embedded. Before each generation, the older messages most similar to the latest few are retrieved and inserted into the prompt through a template, at a chosen position and depth. This brings back relevant parts of a long chat that have fallen out of the context. The chat file itself is not changed.

## Files

With "Enabled for files" on, Data Bank documents and files attached to messages are split into chunks and embedded, and the chunks most similar to the recent messages are inserted into the prompt (Usage/Chats/Data Bank and attachments.md).

## Worldbook entries

Entries with the Vectorized strategy, or all entries if the setting says so, are embedded. Those most similar to the recent messages are activated for the generation and then placed like any other active entry (Usage/World Info/Entries and activation.md).

## Embedding sources

Embeddings can come from OpenAI-compatible APIs and other providers, from Ollama and similar local servers, or from Transformers models that run locally; models SillyTavern has already downloaded are reused. Embeddings from different models cannot be compared, so changing the source or model requires vectorizing again.

## Commands

/vector-query <text> shows what would be retrieved for a text, and /vector-threshold and /vector-max-entries change the similarity threshold and the number of results. /vector-chats-state, /vector-files-state and /vector-worldinfo-state switch the three kinds on or off. For the Data Bank, /db-ingest embeds its files, /db-purge removes their embeddings, and /db-search searches them.
