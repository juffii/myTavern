# 从其他设备访问

myTavern 运行在本机，其他设备通过浏览器访问它。先在 `config.json` 里设置 `auth`：不设密码时，监听非本机地址会拒绝启动。修改 `config.json` 后需要重启。

- **同一局域网**：`"host": "0.0.0.0"`，Windows 防火墙放行 8100 端口，其他设备打开 `http://<本机局域网IP>:8100`。
- **外网（推荐 Tailscale）**：本机和手机都装 [Tailscale](https://tailscale.com) 并登录同一账号，`"host": "0.0.0.0"`，用 `http://<本机的 Tailscale IP>:8100` 访问，不需要公网 IP 或端口映射。
- **外网（Cloudflare Tunnel 等内网穿透）**：`host` 保持 `127.0.0.1`，隧道指向 `http://127.0.0.1:8100`。此时公网任何人都能访问到登录页，**务必设置 `auth`** 并使用强密码。

开启 `allowShell` 后，服务端接受在本机运行命令的请求。界面只在 AI 工具调用中、经过审批后才发出这种请求，但服务端无法区分请求来自界面还是别处，能登录 myTavern 的人都能直接调用（见 [工具与权限](agent.md#本机命令与工作区)）。对外开放时请慎重。服务器插件（`enableServerPlugins`）同理：它们的接口对能登录 myTavern 的人都开放。

## 实现位置

- 配置读取与默认值：`src/server/config.ts`
- 访问密码（HTTP Basic Auth）和非本机地址的启动检查：`src/server/index.ts`
