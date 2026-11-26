/**
 * ST scripts/itemized-prompts.js: what each generation's prompt was made of, by reply (`mesId`), kept per
 * chat in IndexedDB (localforage `SillyTavern_Prompts`, keyed by chat id) like ST. myTavern records a set
 * when a generation's prompt is ready (session `promptBuilt`), with ST's field names: the Chat Completion
 * token counts (`oai*Tokens`) come from the prompt's rendered blocks, the strings from the plan.
 * `promptItemize` is ST's popup, opened by a reply's prompt button (`.mes_prompt`), which shows on replies
 * that have a record.
 */
import localforage from 'localforage';
import DiffMatchPatch from 'diff-match-patch';
import DOMPurify from 'dompurify';
import { Popup, POPUP_TYPE } from './popup';
import { renderTemplateAsync } from './templates';
import { copyText } from './util';
import { t } from '../i18n';
import { toSTMessage } from '@core/llm/content';
import type { GenerationType } from '@core/prompt/plan';
import type { PromptSnapshot } from '@core/session';
import { eventSource, event_types } from './bus';
import { st } from './state';
import { activeTokenizerModel } from './tokenizers';
import { countTokensAsync } from './token-counts';

/** One generation's record, with the fields ST writes (script.js finishGenerating, parseTokenCounts). */
export type ItemizedPrompt = Record<string, any> & { mesId: number };

const promptStorage = localforage.createInstance({ name: 'SillyTavern_Prompts' });

/** ST's live `itemizedPrompts` binding: replaced on load, so read it through the module each time. */
export let itemizedPrompts: ItemizedPrompt[] = [];

const chat = () => st.session?.messages ?? [];
const currentChatId = () => st.session?.file;
const getTokenCountAsync = async (text: unknown) => (typeof text === 'string' && text ? countTokensAsync(text) : 0);

export async function loadItemizedPrompts(chatId?: string | null): Promise<void> {
  try {
    if (!chatId) {
      itemizedPrompts = [];
      return;
    }
    itemizedPrompts = (await promptStorage.getItem<ItemizedPrompt[]>(chatId)) ?? [];
    updateItemizedPromptButtons();
    await eventSource.emit(event_types.ITEMIZED_PROMPTS_LOADED, { chatId });
  } catch {
    console.log('Error loading itemized prompts for chat', chatId);
    itemizedPrompts = [];
  }
}

export async function saveItemizedPrompts(chatId?: string | null): Promise<void> {
  try {
    if (!chatId) return;
    await promptStorage.setItem(chatId, itemizedPrompts);
    await eventSource.emit(event_types.ITEMIZED_PROMPTS_SAVED, { chatId });
  } catch {
    console.log('Error saving itemized prompts for chat', chatId);
  }
}

export async function replaceItemizedPromptText(mesId: number, promptText: unknown): Promise<void> {
  if (!Array.isArray(itemizedPrompts)) itemizedPrompts = [];
  const itemizedPrompt = itemizedPrompts.find(x => x.mesId === mesId);
  if (!itemizedPrompt) return;
  itemizedPrompt.rawPrompt = promptText;
}

export async function deleteItemizedPrompts(chatId?: string | null): Promise<void> {
  try {
    if (!chatId) return;
    await promptStorage.removeItem(chatId);
    await eventSource.emit(event_types.ITEMIZED_PROMPTS_DELETED, { chatId, all: false });
  } catch {
    console.log('Error deleting itemized prompts for chat', chatId);
  }
}

export async function clearItemizedPrompts(): Promise<void> {
  try {
    await promptStorage.clear();
    itemizedPrompts = [];
    await eventSource.emit(event_types.ITEMIZED_PROMPTS_DELETED, { all: true });
  } catch {
    console.log('Error clearing itemized prompts');
  }
}

/** ST itemizedParams: the token counts and percentages its prompt itemization popup shows. */
export async function itemizedParams(prompts: ItemizedPrompt[], thisPromptSet: number, incomingMesId: number): Promise<Record<string, any>> {
  const set = prompts[thisPromptSet];
  const params: Record<string, any> = {
    charDescriptionTokens: await getTokenCountAsync(set.charDescription),
    charPersonalityTokens: await getTokenCountAsync(set.charPersonality),
    scenarioTextTokens: await getTokenCountAsync(set.scenarioText),
    userPersonaStringTokens: await getTokenCountAsync(set.userPersona),
    worldInfoStringTokens: await getTokenCountAsync(set.worldInfoString),
    allAnchorsTokens: await getTokenCountAsync(set.allAnchors),
    summarizeStringTokens: await getTokenCountAsync(set.summarizeString),
    authorsNoteStringTokens: await getTokenCountAsync(set.authorsNoteString),
    smartContextStringTokens: await getTokenCountAsync(set.smartContextString),
    beforeScenarioAnchorTokens: await getTokenCountAsync(set.beforeScenarioAnchor),
    afterScenarioAnchorTokens: await getTokenCountAsync(set.afterScenarioAnchor),
    zeroDepthAnchorTokens: await getTokenCountAsync(set.zeroDepthAnchor),
    thisPrompt_padding: set.padding,
    this_main_api: set.main_api,
    chatInjects: await getTokenCountAsync(set.chatInjects),
    chatVectorsStringTokens: await getTokenCountAsync(set.chatVectorsString),
    dataBankVectorsStringTokens: await getTokenCountAsync(set.dataBankVectorsString),
    modelUsed: chat()[incomingMesId]?.extra?.model,
    apiUsed: chat()[incomingMesId]?.extra?.api,
    presetName: set.presetName || '(Unknown)',
    messagesCount: String(set.messagesCount ?? ''),
    examplesCount: String(set.examplesCount ?? ''),
  };
  if (params.this_main_api) params.mainApiFriendlyName = params.this_main_api === 'openai' ? 'Chat Completion' : params.this_main_api;
  if (params.chatInjects) params.ActualChatHistoryTokens = params.ActualChatHistoryTokens - params.chatInjects;
  // myTavern only generates through Chat Completion: ST's OAI branch
  params.oaiMainTokens = set.oaiMainTokens;
  params.oaiStartTokens = set.oaiStartTokens;
  params.ActualChatHistoryTokens = set.oaiConversationTokens;
  params.examplesStringTokens = set.oaiExamplesTokens;
  params.oaiPromptTokens = set.oaiPromptTokens - (params.afterScenarioAnchorTokens + params.beforeScenarioAnchorTokens) + params.examplesStringTokens;
  params.oaiBiasTokens = set.oaiBiasTokens;
  params.oaiJailbreakTokens = set.oaiJailbreakTokens;
  params.oaiNudgeTokens = set.oaiNudgeTokens;
  params.oaiImpersonateTokens = set.oaiImpersonateTokens;
  params.oaiNsfwTokens = set.oaiNsfwTokens;
  params.finalPromptTokens = params.oaiStartTokens + params.oaiPromptTokens + params.oaiMainTokens + params.oaiNsfwTokens + params.oaiBiasTokens
    + params.oaiImpersonateTokens + params.oaiJailbreakTokens + params.oaiNudgeTokens + params.ActualChatHistoryTokens
    + params.worldInfoStringTokens + params.beforeScenarioAnchorTokens + params.afterScenarioAnchorTokens;
  params.thisPrompt_max_context = (st.session?.config.maxContext ?? 0) - (st.session?.config.maxTokens ?? 0);
  const pct = (n: number) => ((n / params.finalPromptTokens) * 100).toFixed(2);
  params.oaiStartTokensPercentage = pct(params.oaiStartTokens);
  params.storyStringTokensPercentage = pct(params.afterScenarioAnchorTokens + params.beforeScenarioAnchorTokens + params.oaiPromptTokens);
  params.ActualChatHistoryTokensPercentage = pct(params.ActualChatHistoryTokens);
  params.promptBiasTokensPercentage = pct(params.oaiBiasTokens);
  params.worldInfoStringTokensPercentage = pct(params.worldInfoStringTokens);
  params.allAnchorsTokensPercentage = pct(params.allAnchorsTokens);
  params.selectedTokenizer = set.tokenizer || activeTokenizerModel();
  params.oaiSystemTokens = params.oaiImpersonateTokens + params.oaiJailbreakTokens + params.oaiNudgeTokens + params.oaiStartTokens + params.oaiNsfwTokens + params.oaiMainTokens;
  params.oaiSystemTokensPercentage = pct(params.oaiSystemTokens);
  return params;
}

/** the set the popup shows, and the last earlier set with a raw prompt (for "Show Prompt Differences") */
let PromptArrayItemForRawPromptDisplay = -1;
let priorPromptArrayItemForRawPromptDisplay = -1;

/** ST findItemizedPromptSet: the index of the set recorded for `incomingMesId`, if any. */
export function findItemizedPromptSet(prompts: ItemizedPrompt[], incomingMesId: number): number | undefined {
  priorPromptArrayItemForRawPromptDisplay = -1;
  for (let i = 0; i < prompts.length; i++) {
    if (prompts[i].mesId === incomingMesId) {
      PromptArrayItemForRawPromptDisplay = i;
      return i;
    }
    if (prompts[i].rawPrompt) priorPromptArrayItemForRawPromptDisplay = i;
  }
  return undefined;
}

const isMobile = () => window.matchMedia('(max-width: 1000px)').matches;
const flatten = (rawPrompt: unknown) => (Array.isArray(rawPrompt) ? rawPrompt.map(x => x.content).join('\n') : String(rawPrompt ?? ''));

/** ST promptItemize: the popup with how the prompt of reply `requestedMesId` was made, its raw prompt and the difference from the previous one. */
export async function promptItemize(prompts: ItemizedPrompt[], requestedMesId: number | string): Promise<null | void> {
  const incomingMesId = Number(requestedMesId);
  const thisPromptSet = findItemizedPromptSet(prompts, incomingMesId);
  if (thisPromptSet === undefined) return null;

  const params = await itemizedParams(prompts, thisPromptSet, incomingMesId);
  const template = params.this_main_api == 'openai'
    ? await renderTemplateAsync('itemizationChat', params)
    : await renderTemplateAsync('itemizationText', params);
  const popup = new Popup(template, POPUP_TYPE.TEXT);

  const diffPrevPrompt = popup.dlg.querySelector('#diffPrevPrompt') as HTMLElement;
  if (priorPromptArrayItemForRawPromptDisplay >= 0) {
    diffPrevPrompt.style.display = '';
    diffPrevPrompt.addEventListener('click', () => {
      const dmp = new DiffMatchPatch();
      const text1 = flatten(prompts[priorPromptArrayItemForRawPromptDisplay].rawPrompt);
      const text2 = flatten(prompts[PromptArrayItemForRawPromptDisplay].rawPrompt);
      dmp.Diff_Timeout = 2.0;
      const d = dmp.diff_main(text1, text2);
      let ds = dmp.diff_prettyHtml(d);
      // make it readable
      ds = ds.replaceAll('background:#e6ffe6;', 'background:#b9f3b9; color:black;');
      ds = ds.replaceAll('background:#ffe6e6;', 'background:#f5b4b4; color:black;');
      ds = ds.replaceAll('&para;', '');
      const container = document.createElement('div');
      container.innerHTML = DOMPurify.sanitize(ds);
      document.getElementById('rawPromptWrapper')?.replaceChildren(container);
      $('#rawPromptPopup').slideToggle();
    });
  } else {
    diffPrevPrompt.style.display = 'none';
  }
  popup.dlg.querySelector('#copyPromptToClipboard')?.addEventListener('pointerup', async () => {
    await copyText(flatten(prompts[PromptArrayItemForRawPromptDisplay].rawPrompt));
    (window as any).toastr?.info(t`Copied!`);
  });
  popup.dlg.querySelector('#showRawPrompt')?.addEventListener('click', async () => {
    const rawPrompt = flatten(prompts[PromptArrayItemForRawPromptDisplay].rawPrompt);
    // the side view does not fit on phones: a popup of its own
    if (isMobile()) {
      const content = document.createElement('div');
      content.classList.add('tokenItemizingMaintext');
      content.innerText = rawPrompt;
      await new Popup(content, POPUP_TYPE.TEXT, null, { allowVerticalScrolling: true, leftAlign: true }).show();
      return;
    }
    const wrapper = document.getElementById('rawPromptWrapper');
    if (wrapper) wrapper.innerText = rawPrompt;
    $('#rawPromptPopup').slideToggle();
  });
  await popup.show();
}

/** ST updateMessageItemizedPromptButton: a reply's prompt button shows when the reply has a record. */
export function hasItemizedPrompt(mesId: number): boolean {
  return Array.isArray(itemizedPrompts) && itemizedPrompts.some(x => Number(x.mesId) === Number(mesId));
}

/** Shows the prompt button on the rendered replies that have a record (after the records load or change). */
export function updateItemizedPromptButtons(): void {
  for (const el of document.querySelectorAll<HTMLElement>('#chat .mes[mesid]')) {
    if (el.getAttribute('is_user') === 'true') continue;
    const button = el.querySelector<HTMLElement>('.mes_prompt');
    if (button && hasItemizedPrompt(Number(el.getAttribute('mesid')))) button.style.display = '';
  }
}

export function swapItemizedPrompts(sourceMessageId: number, targetMessageId: number): void {
  if (!Array.isArray(itemizedPrompts)) return;
  const sourcePrompts = itemizedPrompts.filter(x => x.mesId === sourceMessageId);
  const targetPrompts = itemizedPrompts.filter(x => x.mesId === targetMessageId);
  sourcePrompts.forEach(prompt => { prompt.mesId = targetMessageId; });
  targetPrompts.forEach(prompt => { prompt.mesId = sourceMessageId; });
  itemizedPrompts.sort((a, b) => a.mesId - b.mesId);
}

export function deleteItemizedPromptForMessage(messageId: number): void {
  if (!Array.isArray(itemizedPrompts)) return;
  itemizedPrompts = itemizedPrompts.filter(x => x.mesId !== messageId);
  for (const prompt of itemizedPrompts.filter(x => x.mesId > messageId)) prompt.mesId -= 1;
}

export function initItemizedPrompts(): void {
  $(document).on('pointerup', '.mes_prompt', async function (this: HTMLElement) {
    const mesIdForItemization = $(this).closest('.mes').attr('mesid');
    if (itemizedPrompts.length) await promptItemize(itemizedPrompts, mesIdForItemization ?? '');
  });
  eventSource.on(event_types.CHAT_DELETED, async (name: string) => { await deleteItemizedPrompts(name); });
  eventSource.on(event_types.GROUP_CHAT_DELETED, async (name: string) => { await deleteItemizedPrompts(name); });
}

// ---- recording (ST script.js finishGenerating) -----------------------------------------------------

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The record ST pushes for a generation, from the prompt myTavern is about to send. */
export function itemizedPromptOf(snapshot: PromptSnapshot, type: GenerationType, mesId: number): ItemizedPrompt {
  const session = st.session!;
  const { plan, result } = snapshot;
  const blocks = result.blocks;
  const tokensOf = (test: (b: (typeof blocks)[number]) => boolean) => sum(blocks.filter(test).map(b => b.tokens));
  const id = (b: (typeof blocks)[number]) => String(b.source ?? '');
  const named = (name: RegExp) => tokensOf(b => name.test(id(b)));
  const main = named(/^main$/), nsfw = named(/^nsfw$/), jailbreak = named(/^jailbreak$/);
  const impersonate = tokensOf(b => /impersonat/i.test(id(b)) || /impersonat/i.test(b.label));
  const nudge = tokensOf(b => /nudge|continue/i.test(id(b)) || /nudge/i.test(b.label));
  const examples = tokensOf(b => b.kind === 'examples');
  const conversation = tokensOf(b => b.kind === 'history');
  const lore = tokensOf(b => b.kind === 'lore');
  const counted = main + nsfw + jailbreak + impersonate + nudge + examples + conversation + lore;
  const total = result.tokens;
  const blockTotal = sum(blocks.map(b => b.tokens));
  const card = session.character.data;
  const extension = session.extensionPrompts;
  const value = (key: string) => (extension[key]?.value ? session.substitute(extension[key].value) : '');
  const note = String(session.header.chat_metadata.note_prompt ?? '');
  const worldInfoString = [plan.lore.worldInfoBefore, plan.lore.worldInfoAfter].filter(Boolean).join('\n');
  const messages = snapshot.messages.map(toSTMessage);
  return {
    // parseTokenCounts
    oaiStartTokens: Math.max(0, total - blockTotal),
    oaiPromptTokens: Math.max(0, blockTotal - counted),
    oaiBiasTokens: 0,
    oaiNudgeTokens: nudge,
    oaiJailbreakTokens: jailbreak,
    oaiImpersonateTokens: impersonate,
    oaiExamplesTokens: examples,
    oaiConversationTokens: conversation,
    oaiNsfwTokens: nsfw,
    oaiMainTokens: main,
    oaiTotalTokens: total,
    // additionalPromptStuff
    rawPrompt: messages,
    mesId,
    allAnchors: [...Object.keys(extension).map(value), note ? session.substitute(note) : ''].filter(Boolean).join('\n'),
    chatInjects: '',
    summarizeString: value('1_memory'),
    authorsNoteString: note ? session.substitute(note) : value('2_floating_prompt'),
    smartContextString: value('chromadb'),
    chatVectorsString: value('3_vectors'),
    dataBankVectorsString: value('4_vectors_data_bank'),
    worldInfoString,
    storyString: '',
    beforeScenarioAnchor: '',
    afterScenarioAnchor: '',
    examplesString: plan.examples.map(e => e.messages.map(m => m.content).join('\n')).join('\n'),
    mesSendString: '',
    generatedPromptCache: '',
    promptBias: '',
    finalPrompt: messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n'),
    charDescription: session.substitute(card.description ?? ''),
    charPersonality: session.substitute(card.personality ?? ''),
    scenarioText: session.substitute(card.scenario ?? ''),
    this_max_context: session.config.maxContext,
    padding: 0,
    main_api: 'openai',
    instruction: '',
    userPersona: session.substitute(session.config.persona?.description ?? ''),
    tokenizer: activeTokenizerModel(),
    presetName: st.presetName ?? '',
    messagesCount: messages.length,
    examplesCount: plan.examples.length,
    generationType: type,
  };
}

/** Records a generation's set (replacing the one of the same reply), as ST does before sending. */
export function recordItemizedPrompt(snapshot: PromptSnapshot, type: GenerationType, mesId: number): void {
  const entry = itemizedPromptOf(snapshot, type, mesId);
  const index = itemizedPrompts.findIndex(item => item.mesId === entry.mesId);
  if (index !== -1) itemizedPrompts[index] = entry;
  else itemizedPrompts.push(entry);
  updateItemizedPromptButtons();
  void saveItemizedPrompts(currentChatId());
}
