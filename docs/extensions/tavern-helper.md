# 酒馆助手与提示词模板

酒馆助手（Tavern Helper，仓库名 JS-Slash-Runner）和提示词模板（Prompt Template，仓库名 ST-Prompt-Template）是 SillyTavern 社区广泛使用的两个第三方扩展。myTavern 不自带它们，也不修改它们：和在 SillyTavern 里一样，从它们的 Git 仓库安装，原样运行。本页说明如何安装、它们各自的用途、myTavern 为它们提供了什么，以及在 myTavern 中使用它们时需要知道的事。

## 安装

打开「扩展程序」抽屉，点击「管理扩展程序」，再点击「安装扩展程序」，分别填入下面两个地址并安装：

```
https://github.com/N0VI028/JS-Slash-Runner
https://github.com/zonde306/ST-Prompt-Template
```

安装需要 Git。两个扩展装好后立即加载，之后也在扩展管理器里检查更新、更新或删除。酒馆助手自带的更新功能调用的是 SillyTavern 的扩展更新接口，myTavern 同样能处理。安装和管理的细节见[安装与管理扩展](/extensions/installing)。

## 它们的用途

酒馆助手让角色卡、预设和全局脚本在页面里运行 JavaScript：脚本可以绑定到角色卡或预设上随之加载，也可以在消息中渲染完整的前端界面（状态栏、面板、小游戏等），并通过 `TavernHelper` 接口读写聊天消息、变量、世界书、预设和角色卡，或发起生成。大量带界面或变量系统的角色卡依赖它。

提示词模板在构建提示词时求值 EJS 模板（`<% %>` 语法），让世界书条目、预设提示词和消息里的内容可以按变量和条件变化，并提供 `EjsTemplate` 接口。

两者的用法、脚本写法和接口说明以它们自己的文档为准，本站不重复。

## myTavern 提供的运行环境

这两个扩展面对的是 SillyTavern 的运行环境，myTavern 在自己的页面里提供同样的环境：

页面全局对象与 SillyTavern 一致，包括 jQuery、toastr、lodash、YAML、zod、showdown、DOMPurify、highlight.js 和 `SillyTavern` 对象；`SillyTavern.getContext()` 具有 SillyTavern 上下文的全部键。扩展按相对路径导入的 SillyTavern 模块（`script.js`、`scripts/extensions.js`、`scripts/world-info.js` 等）由 myTavern 回应，导出与 SillyTavern 1.19.0 相同的名称，背后是 myTavern 的实现。

SillyTavern 的事件（`eventSource` 与 `event_types`）在对应的时机发出，携带同样的数据；斜杠命令和 STscript、宏以及扩展注册的自定义宏都可以使用。扩展直接请求的 SillyTavern 服务器接口也由 myTavern 回应，例如角色卡的读取和保存（包括 SillyTavern 的角色编辑表单）、聊天、世界书、预设、设置、用户角色头像和扩展更新。

生成走 myTavern 自己的提示词组装和连接：酒馆助手的 `generate`、`generateRaw` 与正常发送消息使用同一套预设、世界书和正则。全局正则列表就是 SillyTavern 的 `extension_settings.regex`，提示词模板在生成期间临时加入的过滤正则因此照常生效。世界书全局设置和作者注释也有 SillyTavern 同样的控件，酒馆助手修改世界书设置、读取聊天作者注释的方式都能工作。

## 角色卡脚本与消息里的前端界面

酒馆助手的角色卡脚本保存在角色卡数据的 `extensions.tavern_helper` 中，在 myTavern 中导入、导出、编辑角色卡时都会保留。是否启用某张角色卡的脚本，由酒馆助手自己询问并记录。

酒馆助手把消息里的前端界面和脚本放在页面内的框架（iframe）中运行。myTavern 会在每个同源框架的代码之前加入一小段前置代码，使框架发往 myTavern 的请求和页面本身的请求受同样的权限检查：AI 正在调用工具时，读取或修改角色卡、世界书、预设会先询问你；其余时候不受影响。酒馆助手脚本为 AI 注册的工具，在权限设置里归属于它所在的角色卡、预设或脚本。详见[权限](/agent/permissions)。

## 在 myTavern 中需要知道的

myTavern 内置的助手 Lyra 的工具是一个酒馆助手脚本，使用 Lyra 前需要先安装酒馆助手，见 [Lyra](/lyra/overview)。

`config.json` 中的 `performance.lazyLoadCharacters` 请保持默认的 `false`。开启后，角色列表里未打开过的角色卡只含列表所需的字段；酒馆助手修改角色卡时以列表中的条目为基础保存，未打开过的角色卡可能因此丢失描述等内容。配置项说明见[配置](/admin/configuration)。

在地址后加 `?safemode` 进入的安全模式会跳过所有第三方扩展，包括这两个。智能体试玩角色卡时打开的标签页同样处于安全模式，但会保留酒馆助手和提示词模板，使角色卡的脚本、前端界面和模板照常运行，见[试玩](/lyra/playtesting)。

两个扩展的设置面板在「扩展程序」抽屉里，与 SillyTavern 中的位置相同。加载出错时，按[安装与管理扩展](/extensions/installing)中「扩展加载失败时」一节排查；浏览器控制台中的 `is not available in myTavern` 警告说明扩展用到了 myTavern 尚未实现的 SillyTavern 功能，可以连同报错一起在 myTavern 的 GitHub 仓库反馈。
