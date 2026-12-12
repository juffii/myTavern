# 用 Docker 运行

myTavern 可以放在容器里运行，适合装在服务器、NAS 或不想安装 Node.js 的电脑上。本页说明怎样用 Docker Compose 启动、数据放在哪里、怎样让其他设备访问和更新，以及容器里有哪些不同。

## 准备

需要 Docker 和 Docker Compose。从 myTavern 的仓库取得 `docker-compose.yml`，放进一个单独的文件夹；用 Git 克隆了整个仓库的话，直接在仓库文件夹里操作即可。

## 启动

容器里的 myTavern 监听所有网络接口，所以必须设置访问密码（或者开启用户账户，见下文），否则拒绝启动。在 `docker-compose.yml` 旁边新建一个 `.env` 文件，写入密码：

```ini
MYTAVERN_PASSWORD=换成你自己的密码
```

然后启动：

```bash
docker compose up -d
```

在浏览器打开 `http://127.0.0.1:8100`，用户名填 `user`，密码填上面设置的那个。想换用户名，在 `.env` 里再加一行 `MYTAVERN_USERNAME=...`。

`docker compose logs -f` 查看服务的输出，`docker compose down` 停止。

### 用户账户

想让每个人登录自己的账户，在 `docker-compose.yml` 的 `environment` 里加一行 `MYTAVERN_ACCOUNTS: "1"`，见[用户账户](/admin/accounts)。这时站点密码仍然有效，浏览器先要求输入它，然后才是登录页。

要去掉站点密码、只用账户保护，先删掉 `environment` 里的 `MYTAVERN_PASSWORD` 一行，再给默认用户设置密码，否则没有密码的管理员会让服务拒绝启动：

```bash
docker compose down
docker compose run --rm mytavern npm run recover -- default-user 换成你自己的密码
docker compose up -d
```

## 数据放在哪里

`docker-compose.yml` 把两个文件夹挂进容器，它们在 `docker-compose.yml` 所在的位置：

| 文件夹 | 内容 |
|---|---|
| `docker/data` | 全部数据：角色卡、世界书、预设、聊天、设置、API 密钥和安装的扩展，见[数据与备份](/admin/data-and-backups) |
| `docker/config` | `config.json`，第一次启动时生成，见[配置 config.json](/admin/configuration) |

删除或重建容器不影响这两个文件夹。修改 `config.json` 后运行 `docker compose restart` 生效。监听地址、数据文件夹和密码在容器里由环境变量决定，`config.json` 里的 `host`、`dataDir` 和 `auth` 不起作用。

要使用宿主机上 SillyTavern 的角色卡、世界书和预设，把它的用户数据文件夹只读地挂进容器，并用 `ST_DATA_DIR` 指过去。在 `docker-compose.yml` 的对应位置各加一行：

```yaml
    environment:
      ST_DATA_DIR: /st
    volumes:
      - /path/to/SillyTavern/data/default-user:/st:ro
```

## 让其他设备访问

默认的端口映射是 `127.0.0.1:8100:8100`，只有这台电脑能访问。把它改成 `8100:8100`，同一网络里的其他设备就可以用这台电脑的地址加端口 8100 打开。经公网访问时的注意事项见[远程访问](/admin/remote-access)。

## 更新

```bash
docker compose pull
docker compose up -d
```

镜像随 myTavern 的每个发行版本发布。想用仓库里最新的代码，把 `docker-compose.yml` 里的 `image` 一行注释掉，换成 `build: .`，然后运行 `docker compose up -d --build`。

## 容器里的不同

AI 工具运行的命令和读写的文件都在容器里，碰不到宿主机上没有挂进来的东西。`allowShell` 仍然要在 `config.json` 里打开才生效，见[本机文件与命令](/agent/files-and-commands)。

镜像里没有浏览器，所以给预览截图的功能在容器里不可用，见[预览与工作台](/agent/previews)。
