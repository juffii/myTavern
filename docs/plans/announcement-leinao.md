# myTavern：AI 能在回复里动手做事的酒馆前端
# 项目地址：https://github.com/juffii/myTavern
# 文档：https://juffii.github.io/myTavern/

myTavern 是一个兼容 SillyTavern 生态的角色扮演前端。它独立运行，不需要装酒馆；角色卡、世界书、预设、正则、快速回复照常用，酒馆助手、提示词模板这些扩展从 Git 地址安装，和在酒馆里一样。兼容层目前对应 SillyTavern 1.19.0。

它和酒馆不一样的地方主要是一点：**整个聊天是一场持续的 Agent 会话**。AI 写一条回复的途中可以调用工具，看到结果后接着写，可以连调好几轮；调用和结果都留在聊天记录里，重新生成、滑动、分支各自带着自己的工具记录。

## 主要功能
- **内置助手 Lyra**
  - 随 myTavern 自带的角色。你用对话让她创建、修改角色卡、世界书和预设，她把这些当成文件来读、搜、改，每处改动给出 diff，等你批准。
  - 她能把角色放进一个真实的标签页里试玩，看到实际发出的提示词、回复、变量和脚本报错，再接着改。
  - 她的世界书就是 myTavern 的文档，不会用的地方可以直接问她。
  - 需要先安装酒馆助手，并使用支持工具调用的连接。
- **权限与回退**
  - 工具要改你的角色卡、世界书、预设，或者访问网络、运行命令之前，先问你。许可按工具所属的角色卡、预设、脚本或扩展记录，随时可以收回。
  - 重新生成或删除一条消息时，可以把这条消息里工具对角色卡、世界书、预设和聊天变量的改动一起还原。
  - 读写本机文件和运行命令默认关闭，要在 config.json 里手动打开。
- **提示词缓存**
  - 按连接和模型识别缓存方式，Claude 这类需要断点的自动标好断点。
  - 提示词的组装方式照顾缓存：被关键词触发的世界书条目附在触发它的那条消息后面，不去改动提示词的开头。
  - 输入框旁边有缓存倒计时和命中预测，会告诉你这次请求预计命中多少、从哪一条开始不一样。还有缓存监控和自动续期。
- **上下文管理**
  - 上下文占用明细、每次请求的用量和费用统计、上下文压缩。
- **世界书激活历史**
  - 可以看到每次扫描里哪些条目被激活、因为什么；也可以拿一段文字做测试扫描。
- **关掉页面，回复继续写**
  - 聊天回复的模型请求由服务器接收到底：关掉页面或手机锁屏后，正在写的回复照常收完，回来打开聊天接着看；回复里的工具调用等页面回来再运行。
- **手机和其他设备访问**
  - 设置访问密码后，可以从手机或另一台电脑打开同一个 myTavern。

## 和酒馆的数据
- 电脑上装有酒馆时，myTavern 直接显示它的角色卡、世界书和预设，**不会改动酒馆的文件**。在 myTavern 里修改时，改动另存在 myTavern 自己的库里。
- 聊天、设置和 API 密钥是 myTavern 自己的，不和酒馆共用。聊天文件仍然是酒馆的 JSONL 格式。
- 没装酒馆也没关系，角色卡、世界书和预设照常导入。

## 安装
需要 Node.js 20.11 或更高版本，装扩展还需要 Git。
```
git clone https://github.com/juffii/myTavern.git
cd myTavern
npm install
npm run build
npm start
```
然后打开 http://127.0.0.1:8100 。Windows 下可以直接双击 `Start.bat`。
详细步骤：https://juffii.github.io/myTavern/guide/installation
第一次用可以跟着走一遍：https://juffii.github.io/myTavern/guide/first-chat

## 现在还没有的
- 没有安卓、iOS 和桌面安装包，需要自己装 Node 运行。
- 只支持对话补全（Chat Completion）接口，不支持文本补全。
- 没有 TTS、总结、翻译这几个酒馆自带扩展，没有 SillyTavern Extras。
- 只有单用户，没有多账户。
- 完整的兼容范围：https://juffii.github.io/myTavern/dev/compatibility

## 给写脚本和扩展的作者
- 脚本和扩展可以注册给 AI 调用的工具，支持酒馆的 `registerFunctionTool`。说明在这里：https://juffii.github.io/myTavern/dev/tools-api
- Lyra 本身就是一张角色卡加一个酒馆助手脚本，源码在仓库的 `examples/lyra`，可以当作写工具的参考。

## 反馈
这是第一个公开版本，bug 肯定不少。问题和建议欢迎提 issue 或 PR：https://github.com/juffii/myTavern/issues
开源许可是 AGPL-3.0。
