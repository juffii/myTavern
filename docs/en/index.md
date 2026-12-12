---
layout: home
title: myTavern
titleTemplate: An agent-style roleplay frontend for the SillyTavern ecosystem

hero:
  name: myTavern
  text: The chat is the agent session
  tagline: A roleplay frontend compatible with the SillyTavern ecosystem. The AI calls tools inside its reply and writes on from the results, and all of it stays in the chat record.
  image:
    src: /logo.svg
    alt: myTavern
  actions:
    - theme: brand
      text: Install and start
      link: /en/guide/installation
    - theme: alt
      text: What is myTavern
      link: /en/guide/what-is-mytavern
    - theme: alt
      text: Meet Lyra
      link: /en/lyra/overview

features:
  - title: Tools inside the reply
    details: Within one reply the AI can call tools several times and continue from what they return. Calls and results are saved in the chat, and regenerations, swipes and branches each keep their own tool record.
    link: /en/agent/overview
    linkText: The agent session
  - title: Your ST content, as it is
    details: Character cards, worldbooks, presets, regex scripts and Quick Replies work as they are. Third-party extensions such as Tavern Helper and Prompt Template install from Git, the same way as in SillyTavern.
    link: /en/dev/compatibility
    linkText: Compatibility
  - title: Lyra, the built-in assistant
    details: A character that ships with myTavern. She reads and writes character cards, worldbooks and presets, play-tests characters in a real tab and checks the result, and answers questions about myTavern. Tavern Helper has to be installed first.
    link: /en/lyra/overview
    linkText: Meet Lyra
  - title: Ask first, undo after
    details: Tools ask before they change data or run a command, and what you allow is recorded for the app the tool belongs to. Regenerating or deleting a message can also revert what its tools changed in character cards, worldbooks, presets and chat variables.
    link: /en/agent/permissions
    linkText: How permissions work
  - title: A context you can see
    details: Context usage, usage and cost statistics, context compaction and a prediction of prompt-cache hits keep the cost of a long chat in view.
    link: /en/extensions/context-manager
    linkText: Context Manager
  - title: Standalone, reachable anywhere
    details: SillyTavern is not required; when it is installed on the same computer, its character cards, worldbooks and presets show up directly. With a password set, myTavern can be used from a phone or another computer.
    link: /en/guide/sillytavern-data
    linkText: Using ST data
---

![Mira calls the check_tide tool in her reply to look up the tides, then answers from the result](/screenshots/en/chat.png)

## Start in three steps

[Node.js](https://nodejs.org/) 20.11 or later is required.

```bash
git clone https://github.com/jyf050709/myTavern.git
cd myTavern
npm install && npm run build && npm start
```

Then open `http://127.0.0.1:8100` in the browser. On Windows, double-clicking `Start.bat` does the same: it installs the dependencies, builds and opens the browser. See [Installation and updating](/en/guide/installation) for the details, and [Your first chat](/en/guide/first-chat) for a first walk through.
