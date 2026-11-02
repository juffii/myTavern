# 扩展

扩展都在「扩展程序 → 管理扩展」里管理。myTavern 的扩展与 SillyTavern 的扩展相互独立：不读取 ST 的扩展目录，在 myTavern 里安装、删除也不影响 ST。

| 类别 | 说明 |
|---|---|
| 内置扩展 | myTavern 自带的移植版本：酒馆助手、提示词模板、快速回复、正则、连接管理器、向量存储、角色表情，以及 myTavern 自己的上下文管理。始终存在、可停用，也代替同名的已安装扩展（按文件夹名或 manifest 的 `homePage` 仓库名识别），那些副本不会被加载 |
| 第三方扩展 | 安装在 myTavern 的 `data/extensions/`，按 manifest 的 `loading_order` 在启动时加载 `js`／`css`／`i18n` |

内置扩展各自的说明：[角色表情](expressions.md)、[向量存储](vectors.md)、[上下文管理](context-manager.md)。MVU 不是扩展，由角色卡脚本从网络加载。

## 安装与更新

第三方扩展与 ST 一样从 Git 地址安装（可指定分支或标签），需要本机装有 Git：

- **安装**：克隆到 `data/extensions/<仓库名>/` 后立即加载，不必重新载入页面。只接受 HTTP／HTTPS 地址；仓库根目录没有 `manifest.json` 时安装失败，不留下文件。
- **检查更新／更新**：「检查更新」获取所有 Git 安装的扩展的远程分支，显示落后的提交数；「更新」快进到远程分支，新代码在重新载入页面后生效。
- **删除**：删除扩展文件夹，并清除它的停用记录。
- 也可以手动把扩展文件夹复制进 `data/extensions/`，这样的扩展不能更新。

启用、停用、更新或删除正在运行的扩展后，关闭管理窗口时页面会自动重新载入（与 ST 相同）。

## 加载规则

加载遵循 ST 的规则：

- `disabledExtensions` 停用名单；
- `minimum_client_version`，按本机 ST 版本比较；
- `dependencies`，可依赖内置扩展；
- `requires`：myTavern 没有 Extras API，声明了 Extras 模块的扩展不加载；
- 支持 `generate_interceptor` 和 `hooks`（`activate`、`install`、`update`、`delete`、`enable`、`disable`）。

加载失败、缺少依赖等原因会显示在管理窗口里，不影响页面启动。地址加上 `?safemode` 可跳过所有第三方扩展，用于排查把页面弄坏的扩展。

## ST 模块导入

扩展里 `import ... from '../../../../script.js'`、`'../../../extensions.js'`、`'../../../popup.js'` 这类对 ST 模块的导入，由服务端按 ST 源码的导出名（`src/server/st/modules.json`）生成同名模块，接到 myTavern 的实现上；`chat`、`this_chid`、`name2` 等 ST 中会变化的绑定在每个事件前刷新。myTavern 没有实现的导出仍能导入，调用时在控制台警告。`/lib.js` 与 ST 一样，由服务端把 ST 的 `lib.js` 和其中的库打包成一个模块。

第三方扩展只能用到 myTavern 实现了的 ST 接口，深度依赖 ST 内部状态或界面的扩展可能部分失效，见 [compatibility.md](compatibility.md)。

扩展如何设置世界书条目和预设提示词的生命周期，见 [prompt.md](prompt.md#在数据里设置生命周期)。

## 实现位置

- 发现、Git 安装／更新／删除、ST 模块垫片：`src/server/extensions.ts`
- 页面端加载与内置扩展：`src/web/st/extensions.ts`；manifest 规则：`src/core/st/extensions.ts`
- 对 ST 模块导出的映射：`src/web/st/st-modules.ts`
- 管理窗口：`src/web/ui/extensions.tsx`
