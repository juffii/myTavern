---
strategy:
  type: selective
---
Purpose: apps and what they are allowed, what is asked, answering prompts, the change list, App permissions in the Agent panel, an app's own policy, limits

myTavern's permissions work like an operating system's. Whatever a tool call does is counted to the app the tool belongs to, myTavern keeps what the user always allows each app, and it asks the user about the rest. An app can ask more on its own (Lyra's permission modes and rules: Lyra/Permissions and rewind.md), but it cannot do more than the user allows it.

## Apps

myTavern knows a tool's app by where the tool's function was made when it was registered. A tool of a character card's Tavern Helper script, or of a message's frontend, belongs to that character card, shown by the card's name; a preset's script makes the preset the app, a global script the script itself, and an extension's tool the extension, by its folder name. Tools registered with /tools-register belong to STscript, and tools registered from the page itself (the console, for one) to This page. A subagent's calls belong to the app of their own tools.

## What is asked

The prompt appears above the input box while the tool call runs, unless the app is already allowed the action. These actions are asked:

- reading or changing worldbooks, presets and character cards (changing includes creating, renaming and deleting, and allowing a change also allows reading);
- running slash commands, with the command shown;
- changing or deleting chat messages;
- playing a character card in a tab of its own, which runs its scripts, sends requests and saves its chats;
- reading files on this computer outside the chat's folders, and changing files there, with the change shown (Usage/Agent/Files and commands on this computer.md);
- running commands on this computer, with the command shown (only when allowShell is on, and with user accounts for admins);
- calling a server plugin's routes, asked per plugin;
- searching the web, asked once for all searches, and reading pages, asked per site.

The user's own actions are never asked, and neither are scripts running outside tool calls.

## Answering

The prompt reads "Allow <app> to …?", with a shield icon, and shows the tool and its arguments. Allow is for the rest of this reply. Always allow <app> keeps the grant for this one thing (this worldbook, this folder, this site), and the next choice, when there is one, for everything of its kind: all worldbooks, any website, files anywhere on this computer. Deny comes last. The number keys pick a choice and Esc denies. Text typed in the input box before denying is sent to the AI as the reason, together with the error. Stopping the generation counts as denying. When several read-only calls run together, one prompt lists them all.

## The change list

When a write to a worldbook, preset or character card is asked about, the prompt lists what it changes, part by part: a worldbook's entries and settings; a preset's prompts, order, extension data and parameters; a character card's fields, embedded entries, extension data (such as scripts and regexes) and other information. Each part is marked as added, changed or deleted, can be expanded into a line-by-line comparison, and has a checkbox.

Allowing writes only the checked parts, and the tool's result tells the AI which parts were not applied, with the reason if one was typed. Allow on a change list is for that write only: the next write in the same reply is listed again, while reading the file is not asked again in this reply. Once the app is always allowed to change the file, its writes are no longer listed. Deny writes nothing. Deleting or renaming a file, a new character card picture and a new character card are single changes, applied or denied as a whole.

## App permissions in the Agent panel

What the user always allows is kept in the settings (appPermissions), per app, for every chat. The Agent panel's App permissions lists each app with its grants; each grant can be withdrawn, or all of them, and Full access lets an app do everything without being asked. The apps whose tools are registered right now are listed too, so they can be given access before they ask.

## An app's own policy

An app can add its own policy with SillyTavern.getContext().permissions.setPolicy(policy). Before each access of the app's tools, myTavern calls the policy with what is asked (target, access, detail such as the command or path, the change list), whether the user already allows it (granted), and ask(choices), which puts the app's own question in the same prompt. The policy allows the access (with the parts of a change list to apply) or denies it with a message for the model. When the user has not allowed the app yet, the app's question is also myTavern's: myTavern's choices come first, and any choice but Deny allows the access this time. When the policy allows something the user has not allowed the app, myTavern still asks.

```js
const policy = SillyTavern.getContext().permissions.setPolicy(async request => {
  if (request.access === 'read') return { allow: true };
  const answer = await request.ask([{ id: 'yes', label: 'Yes' }]);
  return answer.choice ? { allow: true, approved: answer.approved } : request.deny(answer.reason);
});
// policy.remove() takes it away
```

permissions.has(target, access) tells whether the app of the running tool may do something without asking, and permissions.describe(target, access) gives its wording for the model and for the user.

## Limits

Scripts have the same rights as the page, so permissions keep the AI from going too far through its tools but do not protect against a malicious script, which can pass itself off as another app or go around the page's checks. Scripts outside tool calls cannot run commands on this computer at all. Whether a character's scripts may run at all is decided by Tavern Helper when the character is opened (Extensions/Tavern Helper/Scripts.md).
