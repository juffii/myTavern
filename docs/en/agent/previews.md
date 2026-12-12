# Previews and the workbench

When a chat's tools work in a folder of this computer, you need to see which files they touched and what the pages they built look like. The workbench is there for that: next to the chat it gives you a file list, an editor, diffs of changes and a page preview. This page describes the parts of the workbench, what the preview can show, how tools take screenshots and open a tab of their own, and which of these need `allowShell`.

## The layout of the workbench

The `</>` button in the top bar opens and closes the **Workbench**. It appears by itself when you open a chat that has a working directory; if you close it in such a chat, it stays closed from then on until you open it again.

With the workbench open, the page has three parts: the **Explorer** along the left edge, the chat in the middle, and the editor area on the right. The top of the editor area is a row of tabs; at the bottom a panel can be opened with two pages, **Background commands** and **Console**, and below that is a status bar. The right edge of the explorer, the left edge of the editor area and the top edge of the panel can be dragged to resize them. The left of the status bar shows how many problems the previewed pages had and opens the **Console** when clicked; the two icons on the right show or hide the explorer and the panel.

On a narrow screen such as a phone, the workbench fills the screen and shows one part at a time, with a row of buttons at the top to switch between **Chat**, **Files**, **Editor** and **Commands**.

## The explorer

The explorer lists the files of the chat's working directory and added folders, each as a root. Click a folder to expand or collapse it, a file to open it in the editor area. It watches the disk, so the list updates by itself when a tool or a command creates or deletes files. For folders inside a Git repository, each file name is followed by its state:

| Mark | Meaning |
|---|---|
| M | Modified |
| A | Added |
| D | Deleted |
| R | Renamed |
| U | Untracked |
| C | Conflict |

Files that Git ignores are shown fainter, and a folder with changes inside carries a dot.

The icons in the header are **New file**, **New folder**, **Refresh** and **Collapse all**. Right-clicking a file or folder offers **New file…**, **New folder…**, **Open in the preview**, **Rename…**, **Delete** and **Copy path**. **Open in the preview** is there for folders and for page files.

When the chat has no folder, the explorer is empty and says to open one under **Working directory** in the **Agent** panel or with `/add-dir`; see [Files and commands on this computer](/en/agent/files-and-commands).

## File tabs

A text file opened from the explorer is shown in an editor where you can change it and save with Ctrl+S (Cmd+S on macOS). A tab with unsaved changes shows a dot, and closing it asks first. Picture files are shown as pictures.

When a tool, a command or another editor changes a file that is open, the tab loads the new content by itself if you have no unsaved changes; if you do, a banner at the top says "The file changed on disk while you were editing it." and you choose **Load it from disk** or **Keep mine**. Saving a file that has changed on disk also asks before overwriting it.

## Diff tabs

When a tool wants to change a file and needs your consent for it, the workbench opens a diff tab for each file in addition to the question panel above the message box, marking the removed and added lines in the file's content. At the top of the tab are the buttons **Accept** and **Reject** and a text box, **Tell the AI why (optional)**; when a tool changes several files at once, each tab has an **Apply this change** checkbox and the button reads **Apply the checked**. Answering here is the same as answering in the question panel.

A diff tab cannot be closed by hand; it goes away once the change is answered. When a question comes up at all is explained under [Permissions](/en/agent/permissions).

## The preview

The **Preview** tab shows a web page inside the workbench. It can show three kinds of sources:

- a folder of this computer, or a file in one, given by its absolute path;
- a port of this computer, such as `5173`;
- a URL of this computer, such as `http://localhost:5173/game`.

URLs on other computers cannot be previewed.

There are several ways to open the preview: type any of the above into the address bar of the preview tab and press Enter; right-click in the explorer and choose **Open in the preview**; click **Preview the folder** next to the working directory in the **Agent** panel; or use the slash command:

```
/preview D:/projects/game
/preview 5173
/preview close
```

`/preview` without an argument previews the chat's working directory, and `/preview close` closes the preview. Tools can open the preview themselves as well.

For a folder, the myTavern server serves its files under the path `/preview/`. A folder with an `index.html` shows that page, one without shows a list of its files. For a port, requests are passed on to that port of this computer, WebSocket connections included, so a dev server's hot reload works as usual; while nothing answers on the port yet, the preview says so and tries again every two seconds. As the preview goes through myTavern's own address, the same preview opens on a phone that reaches myTavern.

The icons to the right of the address bar are **Reload**, **Phone size**, **Open in a browser tab** and **Console**. **Phone size** shrinks the preview to the size of a phone screen.

The **Console** panel collects the logs, errors and failed requests of the previewed pages, and keeps them when a page reloads. Tools can read these records and can run code in the previewed page to click and type, so the AI can check for itself whether the page it built works.

::: warning What a previewed page may do
Previewed pages live at the same address as myTavern. Their code can call myTavern's API and read the data it keeps in the browser, just as a character card's scripts can. Preview only pages you trust.
:::

## Screenshots

Tools can take a screenshot of a preview and show the picture to the AI. The screenshot is taken by a browser the server runs in the background, in a page it opens for this chat alone, not in the preview tab in front of you. The picture is saved in the `screenshots` folder of the chat's scratch folder, at 1280×800 by default. The page is kept for the next screenshot and closes after 15 minutes without use.

Screenshots need Chrome or Edge on the computer myTavern runs on; to use another Chromium browser, give its path in the environment variable `MYTAVERN_BROWSER`. A page opened for a screenshot cannot call myTavern's API.

## Tabs opened by tools

A tool can also open a separate browser tab and play a character card in it with a chosen preset, API connection and global worldbooks. Lyra uses this to test the character cards she writes, see [Playtesting](/en/lyra/playtesting).

You are asked first: about playing this character card in a tab, and about reading the preset and worldbooks to be used. Browsers usually let a page open a new tab only on a click, so when the tab is blocked, a notice titled "A tool wants to open a myTavern tab" appears on the page; click it to open the tab. The same tab is used again and again, and you can switch to it to watch, or use it yourself.

The tab holds a complete myTavern, with a few differences:

- the preset, connection and worldbooks chosen for the play apply only in this tab and do not change your usual settings;
- the chats it produces are saved like any other, and what the card's scripts change in character cards, worldbooks and presets is really changed;
- of the third-party extensions only Tavern Helper and Prompt Template are loaded, and the context manager, vectors and expressions extensions are off;
- there is no question panel here; for what that means for permissions, see [Permissions](/en/agent/permissions).

## What needs allowShell

| Feature | Needs `allowShell` |
|---|---|
| Explorer, file tabs, diff tabs | Yes |
| Previewing the tools' own folders | No |
| Previewing other folders, previewing ports of this computer | Yes |
| Screenshots | As the preview they are taken of; Chrome or Edge is needed besides |
| Background commands | Yes |
| Tabs opened by tools | No |

What `allowShell` means and how to turn it on is explained under [Files and commands on this computer](/en/agent/files-and-commands).
