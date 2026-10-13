import { EXPRESSION_LABELS, EXPRESSION_PROMPT, chooseSprite, parseExpression, spriteStem, type Sprite } from '@core/expressions';
import { st, extensionSettings, charaFileName } from './state';
import { extensionEnabled } from './extensions';
import { api } from '../api';
import type { Register } from './slash-app';
import { t } from '../i18n';

export interface ExpressionSettings {
  api: number; fallback_expression: string; custom: string[]; llmPrompt: string;
  allowMultiple: boolean; rerollIfSame: boolean; visible: boolean;
  position: 'left' | 'right'; size: number;
}
export function expressionSettings(): ExpressionSettings {
  const ext = extensionSettings();
  const saved = ext.expressions ?? {};
  return { api: 99, custom: [], llmPrompt: EXPRESSION_PROMPT,
    allowMultiple: true, rerollIfSame: false, visible: true, position: 'left', size: 360, ...saved,
    fallback_expression: saved.fallback_expression ?? (saved.showDefault ? '#emoji' : 'joy'),
  };
}
export const expressionLabels = () => [...new Set([...EXPRESSION_LABELS, ...(expressionSettings().custom ?? [])])];
export async function saveExpressionSettings(patch: Partial<ExpressionSettings>): Promise<void> {
  const reclassify = 'api' in patch || 'llmPrompt' in patch || 'custom' in patch;
  if (reclassify || patch.visible === false) cancelExpressionRequest();
  extensionSettings().expressions = { ...expressionSettings(), ...patch };
  if (reclassify) lastKey = '';
  await st.saveSettings({ extensionSettings: extensionSettings() });
  if ('fallback_expression' in patch || 'allowMultiple' in patch) show(state.label.startsWith('#') || !state.label ? expressionSettings().fallback_expression : state.label);
  else update({});
  await syncExpressions();
}

const lastMessage = () => st.session?.messages.findLast(m => !m.is_user && !m.is_system && !!m.mes?.trim());
export function expressionCharacter() {
  if (!st.session || (!st.character && !st.groupId)) return undefined;
  if (!st.groupId) return st.character ?? undefined;
  const msg = lastMessage();
  const group = st.groups.find(g => g.id === st.groupId);
  const members = st.characters.filter(c => group?.members.includes(c.avatar));
  return members.find(c => c.avatar === msg?.original_avatar) ?? members.find(c => c.name === msg?.name) ?? members[0];
}
export function expressionOverride(): string {
  const char = expressionCharacter();
  return (extensionSettings().expressionOverrides ?? []).find((e: any) => e.name === charaFileName(char?.avatar))?.path ?? '';
}
export function expressionFolder(): string {
  const char = expressionCharacter();
  return char ? expressionOverride() || char.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/^[.\s]+|[.\s]+$/g, '') : '';
}
export async function setExpressionFolder(value: string): Promise<string> {
  const char = expressionCharacter();
  if (!char) throw new Error(t('Open a character chat first'));
  if (/^[\\/]/.test(value)) value = `${char.name}/${value.slice(1)}`;
  if (value) await loadSprites(value); // validate before persisting
  const name = charaFileName(char.avatar);
  const ext = extensionSettings();
  ext.expressionOverrides = (ext.expressionOverrides ?? []).filter((e: any) => e.name !== name);
  if (value) ext.expressionOverrides.push({ name, path: value });
  await st.saveSettings({ extensionSettings: ext });
  await refreshExpressions();
  return expressionFolder();
}

export async function spriteRequest<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/sprites/${endpoint}`, init);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}
export const loadSprites = (folder: string) => spriteRequest<Sprite[]>(`get?name=${encodeURIComponent(folder)}`);
export async function uploadSprite(folder: string, file: File, stem?: string): Promise<void> {
  const form = new FormData(); form.set('name', folder); form.set('avatar', file);
  if (stem) form.set('spriteName', stem);
  await spriteRequest(file.name.toLowerCase().endsWith('.zip') ? 'upload-zip' : 'upload', { method: 'POST', body: form });
  await refreshExpressions();
}
export async function deleteSprite(folder: string, file: string): Promise<void> {
  await spriteRequest('delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: folder, spriteName: spriteStem(file) }) });
  await refreshExpressions();
}

interface ExpressionState { folder: string; sprites: Sprite[]; label: string; sprite?: Sprite; busy: boolean; error: string }
let state: ExpressionState = { folder: '', sprites: [], label: '', busy: false, error: '' };
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
const update = (patch: Partial<ExpressionState>) => { state = { ...state, ...patch }; changed(); };
export const getExpressionState = () => state;
export const subscribeExpressions = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
let controller: AbortController | undefined;
let epoch = 0;
let loadEpoch = 0;
let owner: typeof st.session = null;
let lastKey = '';
let loading: Promise<void> | undefined;
export function cancelExpressionRequest(): void { epoch++; controller?.abort(); controller = undefined; if (state.busy) update({ busy: false }); }
export function resetExpressions(): void {
  cancelExpressionRequest(); loadEpoch++; owner = null; lastKey = ''; loading = undefined;
  update({ folder: '', sprites: [], sprite: undefined, label: '', error: '' });
}

function show(label: string, exact?: Sprite): void {
  const cfg = expressionSettings();
  update({ label, sprite: exact ?? chooseSprite(state.sprites, label, cfg.fallback_expression || '#none', cfg.allowMultiple, cfg.rerollIfSame, state.sprite?.path) });
}
export async function setExpression(value: string, type = 'expression'): Promise<string> {
  if (!extensionEnabled('expressions')) throw new Error(t('Character Expressions is disabled'));
  if (!expressionCharacter()) throw new Error(t('Open a character chat first'));
  await syncExpressions(false);
  cancelExpressionRequest();
  if (value === '#reset') { update({ sprite: undefined, label: '' }); return ''; }
  const label = value.trim().toLowerCase();
  if (type === 'sprite') {
    const sprite = state.sprites.find(s => s.fileName.toLowerCase() === label || spriteStem(s.fileName) === label);
    if (!sprite) throw new Error(t`Expression image not found: ${value}`);
    show(sprite.label, sprite); return spriteStem(sprite.fileName);
  }
  if (![...expressionLabels(), ...state.sprites.map(s => s.label)].includes(label)) throw new Error(t`Unknown expression: ${value}`);
  show(label); return label;
}

export async function classifyExpression(text: string, signal?: AbortSignal): Promise<string> {
  const labels = [...new Set([...expressionLabels(), ...state.sprites.map(s => s.label)])];
  const cfg = expressionSettings();
  const prompt = (cfg.llmPrompt || EXPRESSION_PROMPT).replaceAll('{{labels}}', labels.join(', '));
  if (!st.settings?.activeProfile) throw new Error(t('Set up the main API connection first'));
  let response = '';
  for await (const ev of api.stream(st.settings.activeProfile, {
    messages: [{ role: 'system', content: prompt }, { role: 'user', content: text.slice(-16000) }],
    max_tokens: 128, temperature: 0, stream: false, tools: [], tool_choice: 'none',
  }, signal, false, { source: 'expressions', character: expressionCharacter()?.name })) {
    if (ev.type === 'text') response += ev.delta;
    if (ev.type === 'error') throw new Error(ev.message);
  }
  const label = parseExpression(response, labels);
  if (!label) throw new Error(t('The main API returned no valid expression label'));
  return label;
}

export async function refreshExpressions(): Promise<void> {
  resetExpressions();
  await syncExpressions();
}
export async function syncExpressions(automatic = true): Promise<void> {
  if (!extensionEnabled('expressions') || !expressionCharacter()) {
    if (state.folder || owner) resetExpressions();
    return;
  }
  const folder = expressionFolder();
  if (owner !== st.session || state.folder !== folder) {
    resetExpressions(); owner = st.session;
    update({ folder });
    const token = loadEpoch;
    loading = loadSprites(folder).then(sprites => {
      if (token !== loadEpoch) return;
      update({ sprites }); show(expressionSettings().fallback_expression || '#none');
    }).catch(err => { if (token === loadEpoch) update({ error: err.message }); });
    await loading;
    if (token !== loadEpoch) return;
    loading = undefined;
  } else if (loading) { const token = loadEpoch; await loading; if (token !== loadEpoch) return; }
  if (st.session?.generating || st.session?.groupBusy) { if (state.busy) cancelExpressionRequest(); return; }
  if (!automatic || !expressionSettings().visible || expressionSettings().api !== 2) return;
  const msg = lastMessage();
  const key = JSON.stringify([folder, st.session?.messages.indexOf(msg!), msg?.swipe_id, msg?.mes]);
  if (key === lastKey) return;
  lastKey = key;
  cancelExpressionRequest();
  if (!msg?.mes?.trim()) { show(expressionSettings().fallback_expression || '#none'); return; }
  const token = epoch;
  const request = new AbortController(); controller = request;
  const timer = setTimeout(() => request.abort(), 60000);
  update({ busy: true, error: '' });
  try {
    const label = await classifyExpression(msg.mes, request.signal);
    if (token === epoch && owner === st.session && folder === expressionFolder()) show(label);
  } catch (err) {
    if (token === epoch) { update({ error: request.signal.aborted ? t('Classifying the expression timed out; click classify again to retry') : (err as Error).message }); show(expressionSettings().fallback_expression || '#none'); }
  } finally {
    clearTimeout(timer);
    if (token === epoch) { controller = undefined; update({ busy: false }); }
  }
}

export function installExpressionCommands(register: Register): void {
  const add: Register = (names, handler, props) => register(names, (ctx, cmd) => {
    if (!extensionEnabled('expressions')) throw new Error(t('Character Expressions is disabled'));
    return handler(ctx, cmd);
  }, props);
  add(['expression-set', 'sprite', 'emote'], (ctx, cmd) => setExpression(ctx.text(cmd), ctx.arg(cmd, 'type', 'expression')), { helpString: 'Sets the character expression; type=sprite picks by image file name, #reset hides it.' });
  add(['expression-last', 'lastsprite'], () => state.label, { helpString: 'Returns the current expression label.' });
  add(['expression-list', 'expressions'], () => JSON.stringify(expressionLabels()), { helpString: 'Returns the available expression labels.' });
  add(['expression-classify', 'classify'], (ctx, cmd) => classifyExpression(ctx.text(cmd)), { helpString: 'Classifies the expression of a text with the main API and returns the label.' });
  add(['expression-folder-override', 'spriteoverride', 'costume'], (ctx, cmd) => setExpressionFolder(ctx.text(cmd)), { helpString: 'Sets the sprite folder; empty restores the default, \\subfolder switches costumes.' });
  add('expression-fallback', async (ctx, cmd) => {
    const value = ctx.text(cmd).trim().toLowerCase();
    if (value) {
      if (![...expressionLabels(), '#none', '#emoji'].includes(value)) throw new Error(t`Unknown expression: ${value}`);
      await saveExpressionSettings({ fallback_expression: value });
    }
    return expressionSettings().fallback_expression;
  }, { helpString: 'Gets or sets the default / fallback expression.' });
}
