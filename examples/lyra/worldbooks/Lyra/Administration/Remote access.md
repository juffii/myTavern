---
strategy:
  type: selective
---
Purpose: opening myTavern from other devices: the login or user accounts, the local network, Tailscale, tunnels, risks

myTavern runs on one computer, and other devices, such as a phone, can open it in a browser. By default it only accepts connections from the computer itself. Opening it to other devices takes two changes in config.json (Administration/Configuration.md), followed by a restart.

## The login comes first

Set auth to a username and password before anything else. myTavern refuses to start when it listens on an address other than this computer's without a login. The login is HTTP Basic Auth and covers the whole interface and API. Failed attempts are limited to 5 a minute per address (rateLimiting.basicAuthMaxAttempts).

User accounts can take the place of auth or come on top of it (Administration/User accounts.md): each person signs in on the login page to an account of their own. With accounts and no auth, a host other than this computer's needs every enabled admin to have a password, or myTavern does not start. The default user, default-user, is an admin and has no password at first: set one in the account panel, or with myTavern stopped run npm run recover -- default-user <password>.

## On the same local network

Set "host": "0.0.0.0" and allow port 8100 through the firewall. Other devices on the same network then open http://<this computer's local IP>:8100.

## From anywhere with Tailscale

Tailscale connects devices into a private network over the internet. Install it on this computer and on the other device, signed in to the same account, set "host": "0.0.0.0", and open http://<this computer's Tailscale IP>:8100. No public IP address or port forwarding is needed, and the traffic is encrypted.

## From anywhere with a tunnel

Cloudflare Tunnel and similar services give myTavern a public https address. Keep "host": "127.0.0.1" and point the tunnel at http://127.0.0.1:8100. Anyone on the internet can then reach the login page, so use a strong password. With host at 127.0.0.1, myTavern does not insist on a login: the tunnel's requests come from this computer and count as local, so the start-up check of auth and of the admins' passwords does not run. With user accounts as the only protection, a single user without a password is signed in automatically for anyone, and with several users, any user without a password is entered with a click. Before opening a tunnel, set auth, or give every admin (better, every user) a password.

## Risks

Basic Auth sends the password with every request. Over a plain http address on the internet it is not encrypted, so Tailscale or an https tunnel is safer than exposing the port directly. While allowShell is on, anyone who can log in can make the server run commands on this computer (with user accounts, any admin), and while enableServerPlugins is on, anyone who can log in can call the plugins' routes.
