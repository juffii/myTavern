---
strategy:
  type: selective
---
Purpose: built-in extensions; installing Tavern Helper, Prompt Template and others; updates, loading rules, safe mode

Extensions add features to myTavern. Some are built in, and others are installed from Git, the same way as in SillyTavern. Extensions are managed under Extensions → Manage extensions.

## Built-in extensions

These extensions come with myTavern and can be disabled but not removed: Quick Replies, Regex, Connection Manager, Vector Storage, Data Bank, Image Generation and Character Expressions, which are SillyTavern's own, and myTavern's Context Manager. If an installed extension has the same name as a built-in one, by its folder or by the repository in its manifest's homePage, it is not loaded, and the built-in one is used instead.

## Tavern Helper and Prompt Template

Two widely used extensions are installed from their own repositories like any other:

- Tavern Helper (JS-Slash-Runner), https://github.com/N0VI028/JS-Slash-Runner, runs scripts, shows interfaces inside messages, manages variables, and provides the tools that character cards' scripts register. Character cards with scripts or status panels need it, and Lyra's tools are a Tavern Helper script (Extensions/Tavern Helper/Overview.md).
- Prompt Template (ST-Prompt-Template), https://github.com/zonde306/ST-Prompt-Template, runs EJS templates in prompts and messages (Extensions/Prompt Template/Templates.md).

Their settings, script libraries and updates are their own and follow the upstream projects.

## Installing, updating and removing

Install extension takes a Git address over http or https, optionally with a branch or tag. The repository is cloned into data/default-user/extensions/<repository>/ and loaded right away; this needs Git on the computer. A repository without a manifest.json at its root is refused, and nothing is left behind. An extension can also be installed by copying its folder into data/default-user/extensions/ by hand, but then it cannot be updated from the panel.

With user accounts on (Administration/User accounts.md), an extension is installed into the current user's own data/<handle>/extensions/ and only that user has it. The extensions in data/_extensions/ are shared: every user has them, and a user's own extension of the same name wins. Admins get Install for all users next to Install, which clones into data/_extensions/. Installing, updating and deleting shared extensions is for admins only: other users see no Install for all users and no update or delete buttons on shared extensions, and the automatic update skips shared extensions for them.

Check for updates fetches every extension installed from Git and shows how many commits each is behind, and Update brings an extension up to date with its remote branch. As in SillyTavern, the enabled extensions whose manifest.json has "auto_update": true are also updated by themselves on the first page load after an update of myTavern changes the SillyTavern version it follows, before they load; config.json's extensions.autoUpdate set to false turns this off. Delete removes the extension's folder. After a running extension is enabled, disabled, updated or deleted, closing the window reloads the page.

myTavern's extensions are separate from SillyTavern's: SillyTavern's extensions folder is not read, and nothing done here changes it.

## Loading rules

Extensions load by SillyTavern's rules. Disabled extensions are skipped, and so are extensions whose minimum_client_version is not met, whose dependencies are missing (built-in extensions count as present), or which require the Extras API, which myTavern does not have. generate_interceptor and hooks in the manifest are supported. Failures and missing dependencies are listed in the Manage extensions window, and the page starts regardless.

## When an extension breaks the page

Adding ?safemode to the end of the page's address opens myTavern without loading any third-party extension. The faulty extension can then be disabled or deleted in Manage extensions.

## Compatibility

Extensions can use the parts of SillyTavern that myTavern implements, including imports of its modules such as script.js, extensions.js and popup.js. A function myTavern does not provide can still be imported, but calling it logs a warning in the browser console. Extensions that depend closely on SillyTavern's internal state or page structure may partly fail.
