---
layout: home
title: myTavern
titleTemplate: 兼容 SillyTavern 生态的智能体式角色扮演前端

hero:
  name: myTavern
  text: 对话即智能体会话
  tagline: 兼容 SillyTavern 生态的角色扮演前端。AI 在回复里调用工具，看到结果后接着写，过程和结果都留在聊天记录里。
  image:
    src: /logo.svg
    alt: myTavern
  actions:
    - theme: brand
      text: 安装并启动
      link: /guide/installation
    - theme: alt
      text: myTavern 是什么
      link: /guide/what-is-mytavern
    - theme: alt
      text: 认识 Lyra
      link: /lyra/overview

features:
  - title: 回复里可以调用工具
    details: 一次回复中，AI 可以多次调用工具并根据结果继续写。调用和结果保存在聊天记录里，重新生成、切换候选回复和分支各自带着自己的工具记录。
    link: /agent/overview
    linkText: 了解智能体会话
  - title: ST 的东西直接用
    details: 角色卡、世界书、预设、正则和快速回复照常使用。酒馆助手、提示词模板等第三方扩展从 Git 安装，方式与在 SillyTavern 里相同。
    link: /dev/compatibility
    linkText: 查看兼容范围
  - title: 内置助手 Lyra
    details: 随 myTavern 提供的角色。她能读写角色卡、世界书和预设，在真实的标签页里试玩角色并检查结果，也能回答 myTavern 怎么用。使用前需要安装酒馆助手。
    link: /lyra/overview
    linkText: 认识 Lyra
  - title: 先问再做，做了能撤
    details: 工具改动数据或运行命令前先请求许可，许可按工具所属的应用记录，可以随时收回。重新生成或删除消息时，可以把工具对角色卡、世界书、预设和聊天变量的改动一并还原。
    link: /agent/permissions
    linkText: 权限如何工作
  - title: 看得见的上下文
    details: 上下文占用、用量与费用统计、上下文压缩，以及提示词缓存的命中预测，让长对话的开销心中有数。
    link: /extensions/context-manager
    linkText: 上下文管理
  - title: 独立运行，随处访问
    details: 不需要安装 SillyTavern；本机装有 ST 时，直接显示它的角色卡、世界书和预设。设置密码后可以从手机或其他电脑访问。
    link: /guide/sillytavern-data
    linkText: 使用 ST 的数据
---

![米拉在回复中调用 check_tide 工具查询潮汐，读到结果后接着回答](/screenshots/zh/chat.png)

## 三步启动

需要 [Node.js](https://nodejs.org/) 20.11 或更高版本。

```bash
git clone https://github.com/jyf050709/myTavern.git
cd myTavern
npm install && npm run build && npm start
```

启动后在浏览器打开 `http://127.0.0.1:8100`。Windows 下也可以直接双击 `Start.bat`，它会安装依赖、构建并打开浏览器。详细步骤见[安装与更新](/guide/installation)，第一次使用可以跟着[第一次对话](/guide/first-chat)走一遍。
