# Installing and managing extensions

myTavern runs extensions from the SillyTavern ecosystem. There are two kinds: built-in extensions ship with myTavern and are always present; third-party extensions are installed from a Git URL, the same way as in SillyTavern. This page covers the extensions panel and the extension manager, which extensions are built in, how to install, enable, update and delete third-party extensions, how extensions are loaded, and what to do when one fails to load.

## The extensions panel and the extension manager

The **Extensions** drawer holds the settings panels of the extensions. The settings of the built-in extensions and the panels third-party extensions insert themselves are all here, in the same place as in SillyTavern. The **Manage extensions** button at the top of the drawer opens the extension manager.

The extension manager lists built-in extensions, third-party extensions and server plugins in three groups. The search box filters by extension name or author, and the drop-down shows **All**, **Built-in extensions**, **Third-party extensions**, **Server plugins** or **Extensions with problems**. Each row shows the extension's name, version, author and current status; third-party extensions also show their folder name and Git branch and commit.

Enabling, disabling, updating and deleting extensions take effect after the page is reloaded. While the manager has changes waiting, its footer says **The page reloads when closed, to apply the changes**, and closing the manager reloads the page.

## Built-in extensions

These extensions ship with myTavern; the names are as the extension manager shows them:

- **Character Expressions**: character expression images, classification with the main API, custom expressions and costume switching. See [Character expressions](/en/extensions/expressions).
- **Image Generation**: pictures and videos from 20+ sources, triggered by `/imagine`, the wand menu, interactive mode and the `GenerateImage` tool. See [Image generation](/en/extensions/image-generation).
- **Data Bank (Chat Attachments)**: global, character and chat files: upload, scrape, enable, move, and the `/db` commands. See [Vector storage and Data Bank](/en/extensions/vectors-data-bank).
- **Quick Replies**: reply sets, auto-execute, context menus, STscript editing and debugging. See [Regex and quick replies](/en/usage/regex-quick-replies).
- **Regex**: global, preset and scoped scripts, ordering, bulk actions and debugging. See [Regex and quick replies](/en/usage/regex-quick-replies).
- **Connection Profiles**: saving and restoring connection settings, and requests made by scripts. See [Connections](/en/usage/connections).
- **Vector Storage**: vector retrieval for chat messages, worldbooks and files. See [Vector storage and Data Bank](/en/extensions/vectors-data-bank).
- **Context Manager**: context usage and cache prediction, usage stats and pricing, context compression. See [Context manager](/en/extensions/context-manager).

Built-in extensions can be switched off with the **Enable** checkbox on their row. The gear button, **Open settings**, jumps to the extension's settings panel in the **Extensions** drawer, and the house button opens the original project's homepage.

The built-in extensions stand in for the corresponding SillyTavern extensions. If the third-party extensions folder holds the same extension as a built-in one (judged by its folder name, or by the repository name its `manifest.json` `homePage` points to), it is not loaded, and its status reads **Replaced by the built-in "…", not loaded**.

## Installing a third-party extension

Installing needs Git on the computer that runs myTavern, findable on the PATH; without it the install fails with `git not found`. The steps:

1. Open the **Extensions** drawer and click **Manage extensions**.
2. Click **Install extension**.
3. Enter the extension's Git URL, for example `https://github.com/author/repo`. Only HTTP and HTTPS URLs are supported.
4. If needed, enter a branch or tag; leave it empty for the default branch.
5. Click **Install**.

myTavern clones the repository into the `extensions` folder of your user folder, that is `data/default-user/extensions/<repository name>`, which has nothing to do with SillyTavern's own extension folders. The folder name is the last part of the URL without `.git`. The repository root must contain a valid `manifest.json`; otherwise the install fails and the cloned folder is removed. If a folder with the same name already exists, the install is refused; delete the existing extension first. With [user accounts](/en/admin/accounts) on, the extension goes into the current user's own `data/<handle>/extensions`, and only that user has it.

A successfully installed extension loads right away, without reloading the page.

You can also copy an extension folder that contains a `manifest.json` straight into `data/default-user/extensions`; it appears in the list after the page is reloaded. A folder put there without its `.git` shows **Not a Git install, cannot update**.

### Installing for all users

The data folder's `data/_extensions` holds the shared extensions, which every user has. With user accounts on, admins find **Install for all users** next to **Install** in the install dialog; it clones the extension into `data/_extensions`. Copying an extension folder straight into `data/_extensions` works too.

When a user's own `extensions` has an extension of the same name as a shared one, that user gets their own. Installing, updating and deleting shared extensions is for admins only: the extension manager of other users has no **Install for all users**, and the rows of shared extensions have no update and delete buttons.

## Enabling, updating and deleting

Each third-party extension's **Enable** checkbox decides whether it loads; changes take effect after the page is reloaded.

**Check for updates** fetches the remote state of every extension installed from Git; each row then shows **N new commits** or **up to date**. The **Update** button (the download icon) fetches and fast-forwards the current branch and then shows **Updated to …; takes effect after reloading**; until the reload the page keeps running the old code. Updating only fast-forwards: if you changed files in the extension's folder so that it diverged from the remote, the update fails with Git's message. When the install named a tag or a commit, the branch column shows **pinned commit**, and the extension cannot be updated.

After a myTavern update changes the SillyTavern version it follows, the first page load updates the extensions before loading them, as SillyTavern does after an upgrade. Only extensions that are not disabled and whose `manifest.json` says `"auto_update": true` are updated; meanwhile a notice in the top right corner reads **Auto-updating extensions. This may take several minutes.** To turn this off, set `extensions.autoUpdate` to `false` in `config.json`; see [Configuration](/en/admin/configuration). With user accounts on, the automatic update skips the shared extensions when a user who is not an admin opens the page.

The branch can only be chosen at install time. To move to another branch, delete the extension and install it again with the new branch.

The **Delete** button (the trash can) removes the whole `data/default-user/extensions/<folder>` (for a shared extension, `data/_extensions/<folder>`) after you confirm; this cannot be undone. Deleting also clears the extension's disabled state, so a later reinstall of the same extension starts enabled.

## How extensions are loaded

On every page load myTavern reads the `manifest.json` of each folder in `data/default-user/extensions` and `data/_extensions`, sorts them by `loading_order` (then by display name), and decides for each whether to load it. The manifest fields myTavern recognises:

| Field | Effect |
|---|---|
| `display_name`, `version`, `author`, `homePage` | Shown in the extension manager |
| `loading_order` | Load order; lower numbers load first |
| `js`, `css` | Entry script (loaded as an ES module) and stylesheet |
| `i18n` | Translation files per language; the one for the current UI language is loaded |
| `minimum_client_version` | Minimum SillyTavern version required. myTavern compares it with SillyTavern 1.19.0, the version it follows; an extension asking for a later one is not loaded |
| `requires` | SillyTavern Extras modules needed. myTavern has no Extras, so an extension that declares them is not loaded |
| `dependencies` | Other extensions required. A built-in dependency must be enabled; a third-party dependency must be loading too |
| `auto_update` | When `true`, the extension is updated automatically after the followed SillyTavern version changes; see the previous section |
| `hooks` | Functions called when the extension is activated, installed, updated, deleted, enabled or disabled |
| `generate_interceptor` | Interceptor function called before every generation |

Extension scripts import SillyTavern's modules by relative path, such as `script.js`, `scripts/extensions.js` and `scripts/popup.js`. myTavern answers these imports with its own implementation, exporting the same names as SillyTavern 1.19.0's modules of the same path. The few names not implemented yet can still be imported; they print a warning in the browser console only when called. The full scope is described in [Compatibility](/en/dev/compatibility).

When an extension's script has not finished loading after 15 seconds, its status reads **Loading timed out; still going in the background**, and it turns to loaded once it finishes.

## When an extension fails to load

Start with the status in the extension manager. When an extension failed to load, the **Manage extensions** button shows in a warning colour, and choosing **Extensions with problems** in the drop-down lists only the extensions with problems. The usual statuses:

- **Failed to load: …**: an error occurred while loading the extension's script or stylesheet; the error message follows.
- **Not loaded: …**: the extension's requirements are not met; the reason follows, such as a later SillyTavern version, Extras modules, or a dependency that is unavailable or disabled.
- **Loaded (…)**: the extension loaded, with a problem such as a missing stylesheet or a load timeout.
- **Safe mode, not loaded**: the page is in safe mode.

The browser console (F12) has more. The extensions' own errors start with `[extensions]`; when an extension calls a SillyTavern function myTavern does not implement yet, a warning of the form `[myTavern] SillyTavern's … is not available in myTavern` appears.

To find out whether a problem comes from an extension, open the page with `?safemode` added to the address, for example `http://127.0.0.1:8100/?safemode`. In safe mode no third-party extension loads, and the extension manager says **Safe mode is on.** Once you know which extension causes the problem, disable it in the extension manager and open the page again at its normal address.

After that, try updating the extension, or check whether its instructions require a particular SillyTavern version. If the problem remains, report it to the extension's author or in myTavern's GitHub repository, with the errors from the console.
