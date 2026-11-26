---
strategy:
  type: selective
---
Purpose: groups: reply strategies, joining or swapping characters, muting, self responses, commands

A group chat puts several characters in one conversation. Groups are created in Character Management with Create New Group, where they get a name, an avatar and their members (Add Members). Group chats are saved in myTavern's own library, in the group chats folder.

## Who replies

After each user message, the group's reply strategy decides which members answer:

| Strategy | Who replies |
|---|---|
| Natural order | members named in the last message reply first; then each member gets a chance to speak based on its Talkativeness; at least one member always replies |
| List order | every member, in list order |
| Pooled order | members who have not spoken since the last user message are picked first, at random |
| Manual | nobody automatically; the user picks a member with its "Generate a reply from this member" button or with /go |

By default the member who just spoke is not picked again right away; Allow Self Responses lets it. Members can be disabled (muted) with their toggle, and muted members never reply on their own.

## How the members' characters reach the AI

The generation handling mode decides which character definitions are in the prompt. With "Swap characters", only the character of the member that is replying is sent. With "Join characters", the fields of all members are joined, either excluding or including the muted ones; Join Prefix and Join Suffix wrap each member's part, and {{char}} inside them stands for that member's name.

## Commands

/go <name> makes a member reply now. /member-add, /member-remove, /member-disable, /member-enable, /member-up and /member-down change the members, and /member-get, /member-peek and /member-count read them.
