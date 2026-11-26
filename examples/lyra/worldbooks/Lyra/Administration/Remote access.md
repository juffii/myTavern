---
strategy:
  type: selective
---
Purpose: opening myTavern from other devices: the login, the local network, Tailscale, tunnels, risks

myTavern runs on one computer, and other devices, such as a phone, can open it in a browser. By default it only accepts connections from the computer itself. Opening it to other devices takes two changes in config.json (Administration/Configuration.md), followed by a restart.

## The login comes first

Set auth to a username and password before anything else. myTavern refuses to start when it listens on an address other than this computer's without a login. The login is HTTP Basic Auth and covers the whole interface and API.

## On the same local network

Set "host": "0.0.0.0" and allow port 8100 through the firewall. Other devices on the same network then open http://<this computer's local IP>:8100.

## From anywhere with Tailscale

Tailscale connects devices into a private network over the internet. Install it on this computer and on the other device, signed in to the same account, set "host": "0.0.0.0", and open http://<this computer's Tailscale IP>:8100. No public IP address or port forwarding is needed, and the traffic is encrypted.

## From anywhere with a tunnel

Cloudflare Tunnel and similar services give myTavern a public https address. Keep "host": "127.0.0.1" and point the tunnel at http://127.0.0.1:8100. Anyone on the internet can then reach the login page, so use a strong password.

## Risks

Basic Auth sends the password with every request. Over a plain http address on the internet it is not encrypted, so Tailscale or an https tunnel is safer than exposing the port directly. While allowShell is on, anyone who can log in can make the server run commands on this computer, and while enableServerPlugins is on, anyone who can log in can call the plugins' routes.
