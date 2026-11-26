---
strategy:
  type: selective
---
Purpose: Quick Reply sets and buttons, auto-execute, automation IDs, context menus, /qr commands

Quick Replies are buttons above the input box. Each button holds a message to send or an STscript to run. Buttons are grouped into Quick Reply sets, and sets can be shown in every chat, in one chat, or in one character's chats. They are set up under Extensions → Quick Reply.

## Sets

Global Quick Reply Sets are shown in every chat, Chat Quick Reply Sets only in the current chat, and Character Quick Reply Sets only in that character's chats. The general settings switch Quick Replies on, combine all sets into one row, show a popout button, place the buttons before the input box, and choose whether the text in the input box is added to a button's message automatically; when that is off, a button can use the {{input}} macro instead.

A set can be created, renamed, duplicated, deleted, imported and exported. Turning off its Buttons option hides its buttons while their automatic runs still happen. Disable Send puts a button's message in the input box instead of sending it. A set can also have a color, used for the buttons or only for their border.

## Buttons

A button has a label, a title shown as its tooltip, and optionally a Font Awesome icon, shown with or without the label. Its message is plain text to send, or an STscript (Scripting/STscript.md). Context Menu lists sets whose buttons appear when the button is right-clicked. Buttons can be copied, moved to another set, and pasted from the clipboard.

## Running automatically

A button can run by itself: when the page starts, on a user message, on an AI message, when the chat changes, when a new chat begins, or before a generation. Invisible hides a button that only runs automatically. A button with an Automation ID runs when a worldbook entry with the same Automation ID activates.

## Commands

Quick Replies can be used and changed from STscript. /qr <index> runs a button. /qr-set, /qr-set-on and /qr-set-off switch a global set, and /qr-chat-set, /qr-chat-set-on and /qr-chat-set-off a chat set. /qr-set-create, /qr-set-update and /qr-set-delete change sets, and /qr-create, /qr-update, /qr-delete and /qr-get change buttons, for example /qr-create set=Tools label=Roll /roll 1d20. /qr-contextadd, /qr-contextdel and /qr-contextclear change context menus, and /qr-list lists the sets.
