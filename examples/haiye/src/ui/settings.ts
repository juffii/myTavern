/**
 * The 设置 window: the game's settings (settings.ts). For now, the world's model: on or off, the connection
 * profile it goes through, the preset whose prompts and parameters it uses, and the two thresholds of its
 * conversation's compression (summarize, then replace), as the chat's. Chosen here, they hold for every chat
 * of the card; a profile or preset deleted since is said, and the world uses the defaults.
 */
import { ctx } from '../env';
import { COMPRESS, loadSettings, saveSettings } from '../settings';
import { esc } from '../theme';

const sec = (title: string) => `<div class="hy-sec">${esc(title)}</div>`;

/** The connection profiles and presets there are now, and the profile in use; empty when unavailable. */
function choices() {
  const c = ctx();
  let profiles: Array<{ id: string; name: string }> = [], presets: string[] = [];
  try { profiles = c.ConnectionManagerRequestService?.getSupportedProfiles() ?? []; } catch { /* the Connection Manager is off */ }
  try { presets = c.getPresetManager?.('openai')?.getAllPresets() ?? []; } catch { /* no presets */ }
  const using = profiles.find(p => p.id === c.extensionSettings?.connectionManager?.selectedProfile);
  return { profiles, presets, using };
}

export function settingsBody(): string {
  const set = loadSettings().world, { profiles, presets, using } = choices();
  const gone = set.profile && !profiles.some(p => p.id === set.profile);
  const presetGone = set.preset && !presets.includes(set.preset);
  const option = (value: string, label: string, on: boolean) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`;
  const off = set.on ? '' : ' disabled';
  const note = (text: string, warn = false) => `<div class="hy-on${warn ? ' warn' : ''}">${esc(text)}</div>`;
  return `<div class="hy-pad hy-set">
    ${sec('世界')}
    <div class="hy-lead">别处的人由另一个模型推进，叙述只写你感知得到的。</div>
    <div class="hy-opts">
      <div class="hy-opt">
        <div class="hy-ol"><b>世界引擎</b>
          <label class="hy-sw" title="${set.on ? '关掉' : '打开'}"><input type="checkbox" data-set="on"${set.on ? ' checked' : ''}><i></i></label></div>
        ${set.on ? '' : note('关着：别处的人照作息走动，由叙述照资料里的反应推进。')}
      </div>
      <div class="hy-opt${off ? ' off' : ''}">
        <div class="hy-ol"><b>连接</b></div>
        <select data-set="profile"${off}>
          ${option('', `跟随当前连接${using ? ` · ${using.name}` : ''}`, !set.profile || !!gone)}
          ${profiles.map(p => option(p.id, p.name, p.id === set.profile)).join('')}
        </select>
        ${gone ? note(`选的「${set.profileName ?? set.profile}」已经不在了，现在跟随当前连接。`, true) : profiles.length ? '' : note('读不到连接配置，只能用当前连接。')}
      </div>
      <div class="hy-opt${off ? ' off' : ''}">
        <div class="hy-ol"><b>预设</b></div>
        <select data-set="preset"${off}>
          ${option('', '不用预设', !set.preset || !!presetGone)}
          ${presets.map(p => option(p, p, p === set.preset)).join('')}
        </select>
        ${presetGone ? note(`选的「${set.preset}」已经不在了，现在不用预设。`, true) : note('用它的参数和启用的提示词，世界引擎的对话放在聊天历史的位置。')}
      </div>
      <div class="hy-opt${off ? ' off' : ''}">
        <div class="hy-ol"><b>生成摘要</b>
          <span class="hy-num"><input type="number" data-set="summarizeAt" min="0" step="8" value="${set.summarizeAt}"${off}><em>千 token</em></span></div>
        ${note(set.summarizeAt > 0 ? '世界引擎的对话长到这么多时，它给前面的经过写一份摘要。' : '0：不压缩，对话一直留着。')}
      </div>
      <div class="hy-opt${off || !(set.summarizeAt > 0) ? ' off' : ''}">
        <div class="hy-ol"><b>替换</b>
          <span class="hy-num"><input type="number" data-set="replaceAfter" min="0" step="4" value="${set.replaceAfter}"${off || !(set.summarizeAt > 0) ? ' disabled' : ''}><em>千 token</em></span></div>
        ${note('摘要写好后又多了这么多，用它替换它覆盖的对话，后来的部分保持原文。0：写好就替换。')}
      </div>
    </div>
    <div class="hy-foot">说明写在世界书「骇夜」的「世界」条目里。</div>
  </div>`;
}

/** Saves a change made in the window; `redraw` draws it again. */
export async function changeSetting(el: HTMLInputElement | HTMLSelectElement, redraw: () => void) {
  const key = el.getAttribute('data-set');
  await saveSettings(s => {
    if (key === 'on') s.world.on = (el as HTMLInputElement).checked;
    if (key === 'profile') {
      s.world.profile = el.value || undefined;
      s.world.profileName = el.value && el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent ?? undefined : undefined;
    }
    if (key === 'preset') s.world.preset = el.value || undefined;
    if (key === 'summarizeAt' || key === 'replaceAfter') s.world[key] = el.value.trim() === '' ? COMPRESS[key] : Math.max(0, Math.round(Number(el.value) || 0));
  });
  redraw();
}
