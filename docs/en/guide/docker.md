# Running with Docker

myTavern can run in a container, which suits a server, a NAS, or a computer where you would rather not install Node.js. This page covers starting it with Docker Compose, where the data is kept, how to let other devices in, how to update, and what is different inside a container.

## Before you start

Docker and Docker Compose are required. Take `docker-compose.yml` from the myTavern repository and put it in a folder of its own; if you cloned the whole repository with Git, work in the repository folder.

## Starting

myTavern in a container listens on every network interface, so an access password is required (or user accounts, see below); without one it refuses to start. Create a `.env` file next to `docker-compose.yml` with the password in it:

```ini
MYTAVERN_PASSWORD=replace-with-your-own-password
```

Then start it:

```bash
docker compose up -d
```

Open `http://127.0.0.1:8100` in the browser and sign in with the user name `user` and the password set above. For another user name, add a line `MYTAVERN_USERNAME=...` to `.env`.

`docker compose logs -f` shows the server's output, and `docker compose down` stops it.

### User accounts

To have each person sign in to an account of their own, add a line `MYTAVERN_ACCOUNTS: "1"` under `environment` in `docker-compose.yml`; see [User accounts](/en/admin/accounts). The site password still applies then: the browser asks for it first, and the login page comes after.

To drop the site password and rely on accounts alone, first delete the `MYTAVERN_PASSWORD` line under `environment`, then give the default user a password, or the admin without a password stops the server from starting:

```bash
docker compose down
docker compose run --rm mytavern npm run recover -- default-user replace-with-your-own-password
docker compose up -d
```

## Where the data is kept

`docker-compose.yml` mounts two folders into the container; they are created where `docker-compose.yml` is:

| Folder | Contents |
|---|---|
| `docker/data` | All data: character cards, worldbooks, presets, chats, settings, API keys and installed extensions; see [Data and backups](/en/admin/data-and-backups) |
| `docker/config` | `config.json`, written on the first start; see [Configuration (config.json)](/en/admin/configuration) |

Removing or rebuilding the container leaves both folders alone. After editing `config.json`, run `docker compose restart`. In a container the listening address, the data folder and the password come from environment variables, so `host`, `dataDir` and `auth` in `config.json` have no effect.

To use the character cards, worldbooks and presets of a SillyTavern on the host, mount its user data folder into the container read-only and point `ST_DATA_DIR` at it. Add one line in each of these places in `docker-compose.yml`:

```yaml
    environment:
      ST_DATA_DIR: /st
    volumes:
      - /path/to/SillyTavern/data/default-user:/st:ro
```

## Letting other devices in

The default port mapping is `127.0.0.1:8100:8100`, which only this computer can reach. Change it to `8100:8100` and other devices on the same network can open this computer's address with port 8100. See [Remote access](/en/admin/remote-access) for what to consider when it is reachable from the internet.

## Updating

```bash
docker compose pull
docker compose up -d
```

An image is published with every myTavern release. To run the latest code in the repository instead, comment out the `image` line in `docker-compose.yml`, put `build: .` in its place, and run `docker compose up -d --build`.

## What is different in a container

The commands AI tools run and the files they read and write are inside the container; nothing on the host is reachable unless it is mounted. `allowShell` still has to be turned on in `config.json`; see [Files and commands on this computer](/en/agent/files-and-commands).

The image contains no browser, so screenshots of previews are not available in a container; see [Previews and the workbench](/en/agent/previews).
