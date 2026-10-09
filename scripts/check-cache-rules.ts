import { CacheRuleMonitor } from '../src/server/cache-rule-monitor';
import { loadConfig } from '../src/server/config';
import { CACHE_RULE_SOURCES, cacheRuleReview, type CacheSourceId } from '../src/core/context/cache-rule-sources';
import { CACHE_RULES } from '../src/core/context/cache-rules';

const monitor = new CacheRuleMonitor(loadConfig().dataDir);
let status = await monitor.check();
const acknowledgement = process.argv.find(arg => arg.startsWith('--ack-reviewed='));
if (acknowledgement) {
  const ids = acknowledgement.slice('--ack-reviewed='.length).split(',');
  if (!ids.length || ids.some(id => !Object.hasOwn(CACHE_RULE_SOURCES, id))) throw new Error('请明确列出已人工复核的来源 ID，例如 --ack-reviewed=openai,router');
  status = monitor.acknowledgeReviewed(ids as CacheSourceId[]);
}
for (const id of Object.keys(CACHE_RULE_SOURCES) as CacheSourceId[]) {
  const check = status.sources[id];
  const review = cacheRuleReview([id]);
  console.log(`${CACHE_RULE_SOURCES[id].name}: ${check?.error ? `检查失败：${check.error}` : check?.changedAt ? '文档有变化，待人工复核' : '文档已检查'}；规则核实 ${review.verifiedAt}${review.stale ? '（超过复核周期）' : ''}`);
  if (check?.changedAt) console.log(`  需复核的规则：${CACHE_RULES.filter(r => r.sourceIds?.includes(id)).map(r => r.id).join(', ')}`);
}
console.log('抓取结果不更新规则核实日期；文档有变化时请修改 src/core/context/cache-rules.json 中的规则和来源日期，并运行缓存测试。');
if (Object.values(status.sources).some(check => check?.error)) process.exitCode = 1;
