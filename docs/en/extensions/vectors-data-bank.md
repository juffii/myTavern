# Vector storage and Data Bank

Vector Storage turns chat messages, worldbook entries and files into vectors (embeddings) and, before every generation, finds the content most related to the latest messages and puts it in the prompt. The Data Bank is where reference files are kept, in three scopes (global, character and chat); its content reaches the prompt through Vector Storage. This page covers the embedding sources Vector Storage supports, the settings of each part, where vectors are stored, and how to use the Data Bank and message attachments.

## Vector Storage at a glance

The settings are in the **Vector Storage** panel of the **Extensions** drawer, in three parts, all off by default:

- **World Info**: the worldbook entries most similar to the latest messages are activated.
- **Files**: the most relevant chunks of Data Bank files and message attachments go into the prompt.
- **Chat vectorization**: earlier messages related to the latest ones are taken out of this request's chat history and inserted together at a chosen position.

Vectors are computed and stored by myTavern's server, in the `vectors` folder of your user folder, at `data/default-user/vectors/<source>/<collection>/<model>/index.json`. Chat messages get a collection per chat file, worldbooks one per book, and each file one of its own. The format is the same as SillyTavern's `vectors` folder, so an index copied from SillyTavern reads as it is.

## Embedding sources

**Vectorization source** picks the service that computes the vectors. Indexes are kept per source and model, so after switching either you need to vectorize again.

| Source | Needs | Default model |
|---|---|---|
| Local (Transformers) | Nothing | Xenova/all-mpnet-base-v2 |
| Custom (OpenAI-compatible) | API URL and model; key optional | None |
| OpenAI | Key | text-embedding-ada-002 |
| SiliconFlow | Key; China or international site | Qwen/Qwen3-Embedding-0.6B |
| OpenRouter | Key | openai/text-embedding-3-large |
| Google AI Studio | Key | gemini-embedding-001 |
| Cohere | Key | embed-english-v3.0 |
| MistralAI | Key | mistral-embed |
| TogetherAI | Key | togethercomputer/m2-bert-80M-32k-retrieval |
| NomicAI | Key | nomic-embed-text-v1.5 |
| Electron Hub | Key | text-embedding-3-small |
| Chutes | Key | chutes-qwen-qwen3-embedding-8b |
| NanoGPT | Key | text-embedding-3-small |
| Ollama | Server URL (default `http://localhost:11434`) | mxbai-embed-large |
| llama.cpp | Server URL (default `http://localhost:8080`) | None |
| vLLM | Server URL (default `http://localhost:8000`) and model | None |

Local (Transformers) computes on myTavern's server with transformers.js and needs no key. The component it uses is installed by `npm install` as an optional dependency; the model is downloaded on first use and kept in the `_cache` folder of the data directory. If a SillyTavern data directory is configured and SillyTavern has already downloaded the same model, SillyTavern's cache is used.

**Custom (OpenAI-compatible)** sends its requests to the **API URL** followed by `/embeddings`. For Ollama you can tick **Keep the model in memory**. Some sources have a **Get model list** button that reads the available models from the service.

Sources that need a key have an **API Key** field in the panel; a saved key is kept only on the server. When Vector Storage has no key of its own for a source, it uses the key a connection profile in **API Connections** saved for the same provider; the status then reads **Uses the same provider's key saved in API Connections**.

## General settings

| Setting | Default | Description |
|---|---|---|
| Query messages | 2 | How many recent messages to search with |
| Score threshold | 0.25 | 0–1; results scoring below it are ignored |
| Chunk boundary | Empty | A custom separator preferred when splitting text, such as `###` |
| Include in World Info Scanning | Off | The inserted vector content also takes part in worldbook keyword scanning |

## World Info

With **Enable for World Info** ticked, set a worldbook entry's status to **🔗 Vectorized**, and the entries of that kind most similar to the latest messages are activated; the entries' keyword rules still apply. **Enable for all entries (not only vectorized ones)** includes every entry. **Max entries** defaults to 5. Each worldbook is vectorized automatically when needed.

## Files

With **Enable for files** ticked, both Data Bank files and message attachments take part in retrieval:

- Data Bank files are split into chunks, and the chunks most similar to the latest messages are inserted with the **Injection Template** at the **Injection Position**.
- A file attached to a message whose text is larger than the message attachments' **Size threshold (KB)** is replaced, in this prompt, by its most relevant chunks.

Each of the two has its own set of parameters:

| Setting | Message attachments default | Data Bank files default |
|---|---|---|
| Size threshold (KB) | 10 | 5 |
| Chunk size (chars) | 5000 | 2500 |
| Chunk overlap (%) | 0 | 0 |
| Retrieve chunks | 2 | 5 |

The Data Bank **Injection Template** defaults to the following; `{{text}}` is replaced by the retrieved chunks:

```
Related information:
{{text}}
```

**Injection Position** is **Before the main prompt**, **After the main prompt** (the default) or **In chat @ depth**; with depth you also set **Depth** (default 4) and **Role**. **Only chunk on custom boundary** splits only at the **Chunk boundary**. **Translate files into English before processing** takes effect only when an extension provides translation. **Vectorize All Files** processes the Data Bank files and the current chat's message attachments right away, and **Purge Files** deletes their vectors.

## Chat vectorization

With **Enable for chat messages** ticked, myTavern vectorizes messages in the background after the chat changes. Before a generation, with the latest messages as the query, related earlier messages are taken out of this request's chat history and placed at the **Injection Position** with the **Injection Template**. The chat file itself does not change.

| Setting | Default | Description |
|---|---|---|
| Include hidden messages | Off | Hidden messages are vectorized too |
| Injection Template | See below | `{{text}}` is replaced by the retrieved messages |
| Injection Position | After the main prompt | With **In chat @ depth**, the depth defaults to 2 |
| Retain# | 5 | The latest this many messages are never taken out |
| Insert# | 3 | At most this many related messages are inserted |
| Chunk size (chars) | 400 | Chunk size for long messages; 0 means no chunking |

The default chat injection template:

```
Past events:
{{text}}
```

With **Summarize chat messages for vector generation** ticked, messages are summarized before they are vectorized. **Summary source** is **Main API (the current chat connection)** or **Custom connection**; a custom connection has its own source, API URL, key, model and maximum reply length, and **Test connection** checks it. You can also set the **Summary prompt**, the **Minimum length** (default 200 characters; shorter messages are not summarized) and **Retries**. **Summarize chat messages when sending** summarizes a message as soon as it is sent.

**Vectorize All** processes every message of the current chat right away, **View Stats** shows what is vectorized, and **Purge Vectors** deletes the current chat's vectors. **Purge all indexes** at the bottom of the panel deletes every vector index myTavern has saved; this cannot be undone.

## Data Bank

The Data Bank opens from **Open Data Bank** in the wand menu or with the `/db` slash command. It has three scopes:

- **Global Attachments**: available to all characters in all chats.
- **Character Attachments**: available to the current character in all chats it is in. They are kept only in the local settings and are not exported with the character card.
- **Chat Attachments**: available to all characters in the current chat.

The files themselves are kept in `data/default-user/user/files`. **Add** in each scope offers several sources:

- Notepad: create a text file from scratch.
- File: upload a file from your computer; files can also be dragged into the window.
- Web: download a web page and extract its text.
- YouTube: download a video's transcript.
- MediaWiki, Fandom: download wiki pages; these need SillyTavern's `fandom` server plugin, see [Server plugins](/en/extensions/server-plugins).

Plain text files are saved as they are; PDF, Markdown, HTML and EPUB are converted to text when uploaded. Word, Excel, PowerPoint and OpenDocument files need SillyTavern's `office` server plugin to be converted. Other binary files are refused, and a single file can be at most 350 MB.

Each file in the list can be viewed, edited, enabled or disabled, moved between scopes, downloaded and deleted; **Bulk Edit** works on several files at once. Files can also be managed with slash commands: `/db-list`, `/db-get`, `/db-add`, `/db-update`, `/db-enable`, `/db-disable`, `/db-delete`.

## How Data Bank content reaches the prompt

Data Bank files reach the prompt only through Vector Storage. With **Enable for files** ticked in **Vector Storage**, before every generation the enabled files of the global scope, the current character and the current chat are vectorized as needed, and the chunks most similar to the latest messages are inserted with the Data Bank template and position. Without **Enable for files**, Data Bank files do not go into the prompt, though other extensions that support attachments can still read them.

The related slash commands: `/db-ingest` vectorizes all Data Bank files right away, `/db-purge` deletes their vectors, and `/db-search` searches the Data Bank and returns the matching files or chunks. Vector Storage also has `/vector-threshold`, `/vector-query` and `/vector-max-entries` to read or change those settings, and `/vector-chats-state`, `/vector-worldinfo-state` and `/vector-files-state` to read or switch the three parts.

## Message attachments

A message you send can carry files: click **Embed file or image** in the wand menu to choose files, or paste a picture straight into the input box. Files waiting to be sent show above the input box and can be removed one by one. **Embed file or image** in a message's actions menu adds files to an existing message.

Pictures, videos, audio and text files (such as txt, md, json, csv, yaml, xml, html and common source code files) can be attached. Pictures, videos and audio are saved in `data/default-user/user/images/<character name>/` and shown in the message. Text files are saved in `data/default-user/user/files/`, and their content goes into the prompt before the message's text; with Vector Storage's **Enable for files** on and the text over the message attachments' size threshold, only the most relevant chunks go in. Put PDFs and other files that need converting into the Data Bank.
