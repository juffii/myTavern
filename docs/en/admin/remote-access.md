# Remote access

By default only the computer that runs myTavern can open it. This page explains how to use it from a phone or another computer: opening it to the local network, setting a password or turning on user accounts, putting it behind a tunnel or a reverse proxy, what to know about HTTPS, how to make it open faster over a slow connection, and security advice for an instance that is open to others.

<img src="/screenshots/en/chat-phone.png" width="300" alt="A myTavern chat opened on a phone, with the tool call in the reply opened">

## Access on the local network

To let devices on the same Wi-Fi or local network reach it, change two keys in `config.json`: set `host` to `"0.0.0.0"`, and set `auth`.

```json
{
  "host": "0.0.0.0",
  "port": 8100,
  "auth": { "username": "me", "password": "a-long-password-of-your-own" }
}
```

1. Edit `config.json` in the myTavern folder, adding or changing the keys above and leaving the others as they are.
2. Restart myTavern. The startup window should show `myTavern server on http://0.0.0.0:8100 (password required)`.
3. Find this computer's IP address on the local network; on Windows, run `ipconfig` in a command prompt.
4. In the browser of the phone or the other computer, open `http://the-computer's-IP:8100` and enter the user name and password when asked.

If it does not open, first make sure both devices are on the same network, then check that this computer's firewall lets the port through. The keys of `config.json` are described in [Configuration (config.json)](/en/admin/configuration).

Instead of setting `auth`, you can turn on user accounts; see [User accounts](#user-accounts) below.

## The password

`auth` is one user name and password for the whole of myTavern. It protects the interface and every endpoint, using the browser's built-in user name and password prompt. The browser remembers it after you enter it once. Once it is set, opening the page on the computer that runs myTavern asks for it too.

When `host` is not `127.0.0.1`, `localhost` or `::1`, a password or user accounts are required. With neither (an empty `password` counts as none), the server refuses to start and prints this in the window:

```text
myTavern is set to listen on "0.0.0.0", which lets other devices reach myTavern, but no password is set.
Add "auth": { "username": "...", "password": "..." } to config.json (in a container: set MYTAVERN_PASSWORD), turn on user accounts ("enableUserAccounts": true), or set "host" back to "127.0.0.1".
```

Add `auth` as it says, turn on user accounts, or set `host` back to `"127.0.0.1"`, and start again.

One address can try at most 5 wrong passwords a minute; after that it has to wait before trying again. The number comes from `rateLimiting.basicAuthMaxAttempts` in `config.json`. Even so, make the password long and random, and do not reuse one from elsewhere.

## User accounts

With user accounts on (`"enableUserAccounts": true` in `config.json`), whoever opens myTavern first signs in to their own account on the login page. Each person sees only their own character cards, chats, settings and API keys, and things that affect the whole server, such as running commands and installing shared extensions, are for admins only. Accounts can replace `auth` or be used together with it.

With accounts on and no `auth`, when `host` is not an address of this computer, every enabled admin must have a password, or the server refuses to start; users without a password who are not admins only get a warning. The existing data belongs to the default user, `default-user`, which is an admin and starts without a password; set one in the account panel, or stop myTavern and run `npm run recover -- default-user <new password>`.

Accounts are described in full, with the login page, the admin panel, forgotten passwords and the limits on sign-in attempts, in [User accounts](/en/admin/accounts). The same page covers what an instance open to people you do not know needs: open registration, signing in with GitHub or Discord, storage quotas, and the limit on private addresses.

## Access through a tunnel or a reverse proxy

To use myTavern from networks outside your home, the usual way is to put it behind a tunnel service or a reverse proxy, which provides an HTTPS address reachable from outside and passes the requests on to `http://127.0.0.1:8100` on this computer. How to set that up depends on the tool you use; this section only covers what matters on myTavern's side.

::: warning Set a password even when host stays 127.0.0.1
When the tunnel client or reverse proxy runs on the same computer as myTavern, it connects to the local address, so `host` does not need to change. But then the server does not insist on a password, while people outside can already reach it through the tunnel. Be sure to set `auth` yourself, or to set up access control at the tunnel or reverse proxy.

The same holds when user accounts are the only protection: requests through the tunnel look to myTavern as if they came from this computer, and the start-up check of the admins' passwords does not run. With a single user that has no password, anyone who opens the login page is signed in as that user; with several users, a user without a password can be entered with one click. Before opening access, give every admin (better, every user) a password, or keep `auth`; see [User accounts](/en/admin/accounts#before-opening-access).
:::

A reverse proxy has to pass the original `Host` request header on to myTavern unchanged, or set `X-Forwarded-Host`. myTavern refuses API requests whose origin does not match the host name, answering 403 with `forbidden origin`; when the page opens but every action fails, this is the likely cause.

Replies are streamed, so the proxy must not hold a response back until it is complete, or replies will appear all at once at the end. While the model produces nothing for a long time, myTavern sends a keepalive line every 20 seconds so that a proxy does not drop the connection for being idle.

## HTTPS

myTavern itself serves HTTP only, not HTTPS. Over HTTP, the password and all chat content cross the network unencrypted. On a trusted local network at home that is usually acceptable; across public networks, have the tunnel or reverse proxy provide HTTPS, and do not expose myTavern's HTTP port directly to the internet.

HTTPS also affects how fast the page opens: browsers only let a page keep itself on the device under HTTPS or a local address, see the next section.

## Opening speed

When myTavern is opened over a slow connection, most of the time goes into downloading: the page itself, the extensions' scripts, and every character card. myTavern does the following to download less:

- The page and its scripts, the avatars and the background images are kept on the device after the first visit; later the kept copy is shown first and updates are checked in the background. This needs HTTPS or a local address.
- Once a character card or worldbook has been downloaded, it is downloaded again only when the server confirms that it changed.
- Lists and chats use reduced-size images for avatars, and responses are compressed.

So a device's first visit is the slowest, and later ones are much faster.

With many characters or large character cards, you can turn on lazy loading in `config.json`:

```json
{
  "performance": { "lazyLoadCharacters": true }
}
```

With it on, the page fetches only the fields the character list needs when it starts, and downloads a character's full card when that character is opened. The cost is that extensions relying on complete character data see only the list fields; it is off by default so that extensions see the same data as in SillyTavern.

## Long generations

The model request of a chat reply is made by the server. When you close the page, lock the phone or the connection drops, the server keeps receiving the reply, and the next page that opens the chat shows it from where it has got to and writes it into the chat file. Tool calls in the reply run only once a page has the chat open again; see [Background generation](/en/agent/background-generation).

## Security advice

Anyone who gets past the password can do everything you can do in the interface: read all chats and character cards, send requests with your API keys, change settings and install extensions. With user accounts on, what each user can do is limited to their own data, while admins can still do all of these. Before opening access, check each of these:

- The password is strong, and access goes only over HTTPS or a trusted local network. With user accounts on, every admin has a password.
- `allowShell` stays off unless you really need it. While it is on, requests that pass the password check can run commands on this computer, so a leaked password means someone controls the computer. What it does is described in [Files and commands](/en/agent/files-and-commands).
- `allowKeysExposure` stays off, so that even someone who gets into the interface cannot see your API keys in full.
- `enableServerPlugins` is on only when needed, and you install only plugins and extensions from sources you trust.
- When people you do not know can sign in (open registration, or GitHub or Discord sign-in that creates accounts), a default storage quota is set in **Sign-in & limits**, and other users are not admins. See [User accounts](/en/admin/accounts#before-opening-access).
- With accounts on, users who are not admins cannot make the server reach private addresses on this computer or the local network. Turn on `privateAddressWhitelist` and list services there in `allowedRanges` only when other users should use them; see [Private addresses](/en/admin/configuration#private-addresses).
- When remote access is no longer needed, set `host` back to `"127.0.0.1"` and shut the tunnel down.
