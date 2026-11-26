# 提示词缓存

上下文管理扩展按当前 API 的缓存规则预测提示词缓存命中，并在支持时自动续期。界面入口：输入框上方的状态栏，以及扩展抽屉的「上下文管理 → 提示词缓存」。

## 命中预测

状态栏的**预计缓存命中**按当前 API 的缓存规则比较请求前缀，应用各模型的最低长度、断点限制与时效。接口、密钥选择或额外参数变动后隔离旧记录；未公开时长时不显示确定倒计时，实际命中以服务商 usage 为准。

聊天历史之前的内容每轮保持不变才能命中，写角色卡时每轮都会变的内容应放在深度 0，见 [prompt.md](prompt.md#每轮快照)。

## 规则与识别

「提示词缓存」页显示当前规则及可搜索的规则表，包括方式、最低 tokens、默认／长缓存时长、读取是否刷新、官方来源与核实日期。服务端请求、AI 回复配置、命中预测与续期使用同一份 `src/core/context/cache-rules.ts`。

- 优先按 URL 主机名识别，再按 API 来源推断代理；未知中转不会仅凭模型名套用官方规则。
- 时长明确区分公开值、估算和未知，手动时长只用于本连接估算。
- 读取不刷新时效的规则不进行自动续期。

## 缓存模式与上游

- 现代 OpenAI、OpenRouter Gemini、已登记的 DashScope 模型和 MiniMax Anthropic 接口可选择隐式／显式模式，连接记录会保存选择；显式断点采用各接口对应的格式。
- OpenRouter 的 Alibaba 显式规则只在 `extraBody.provider.only` 为单一 Alibaba 且 `allow_fallbacks: false` 时生效，`order` 只是偏好。
- 未固定上游时也会续期：OpenRouter 会把命中缓存的重复请求路由到同一服务商（粘性路由，闲置 10 分钟失效）；续期落到别家、没读到缓存时会停止续期并提示。
- Opus 4.7 的 Bedrock 阈值、Vertex Gemini 的平台阈值与直连分别登记；原生 AWS / Vertex 和 Azure 旧式部署路径没有接入当前适配器，会显示能力说明并暂停预测及续期。
- OpenAI 的 24h 是保留上限，倒计时按典型 30 分钟估算。

## 规则维护

每个官方来源单独保存人工核实日期，超过 30 天提示复核。「检查官方文档变化」建立／比较文档指纹，可选每天自动检查，结果保存在 `data/cache-rule-checks.json`；检查失败保留上次成功指纹，变化提示持续保留。抓取成功不代表规则已核实，也不会自动改写语义规则。首次抓取只建立比较基线，网页结构变化也可能触发提示。

维护步骤：

1. 查看变化的文档，更新 `src/core/context/cache-rules.ts`、`cache-rule-sources.ts` 的规则及对应日期。
2. 运行缓存测试：`npx vitest run tests/cache-rules.test.ts tests/cache-rule-monitor.test.ts`，以及浏览器测试 `node --import tsx tests/browser/cache.mjs`。
3. 用 `npx tsx scripts/check-cache-rules.ts --ack-reviewed=openai,router` 明确确认已复核的来源，清除这些来源的变化提示。

不带参数运行 `npx tsx scripts/check-cache-rules.ts` 只检查官方文档变化，失败来源明确报告，不自动更新规则。

## 实现位置

- 规则：`src/core/context/cache-rules.ts`、`cache-rules.json`、`cache-rule-sources.ts`、`cache-rule-table.ts`；用户手动规则：`cache-user-rules.ts`
- 前缀比较：`src/core/context/cache.ts`；页面端预测与续期：`src/web/st/context-manager/cache.ts`
- 官方文档检查：`src/server/cache-rule-monitor.ts`
- 界面：`src/web/ui/context-cache.tsx`、`context-cache-rules.tsx`
