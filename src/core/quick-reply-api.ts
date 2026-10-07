import { addQuickReply, normalizeQuickReplySet, type QuickReply, type QuickReplyConfig, type QuickReplySet } from './quick-reply';

export interface QuickReplyApiHost {
  sets: QuickReplySet[];
  globalConfig: () => QuickReplyConfig;
  chatConfig: () => QuickReplyConfig | undefined;
  saveSet: (snapshot: QuickReplySet) => Promise<unknown>;
  deleteSet: (name: string) => Promise<void>;
  saveConfig: () => Promise<void>;
  changed: () => void;
  failed: (error: Error) => void;
  execute: (set: QuickReplySet, qr: QuickReply, args: Record<string, string>, options: any) => Promise<string>;
  executeIndex: (index: number) => Promise<string>;
}

/** ST's API mutates synchronously; disk writes are serialized and may be explicitly awaited. */
export class QuickReplyApi {
  private writes: Promise<void> = Promise.resolve();
  private error: Error | undefined;
  constructor(private host: QuickReplyApiHost) {}

  private enqueue(work: () => Promise<unknown>): void {
    this.writes = this.writes.then(async () => {
      try { await work(); }
      catch (error) { this.error = error as Error; this.host.failed(this.error); }
    });
  }
  async whenIdle(): Promise<void> {
    // A write may enqueue another write while running.
    let pending: Promise<void>;
    do { pending = this.writes; await pending; } while (pending !== this.writes);
    if (this.error) { const error = this.error; this.error = undefined; throw error; }
  }
  save(set: QuickReplySet): void {
    const snapshot = structuredClone(set);
    this.host.changed();
    this.enqueue(() => this.host.saveSet(snapshot));
  }
  private configChanged(): void {
    this.host.changed(); this.enqueue(() => this.host.saveConfig());
  }
  getSetByName(name: string): QuickReplySet | undefined { return this.host.sets.find(set => set.name === name); }
  requireSet(name: string): QuickReplySet {
    const set = this.getSetByName(name);
    if (!set) throw new Error(`No quick reply set with name "${name}" found.`);
    return set;
  }
  getSetByQr(qr: QuickReply): QuickReplySet | undefined { return this.host.sets.find(set => set.qrList.includes(qr)); }
  getQrByLabel(setName: string, label: string | number): QuickReply | undefined {
    return this.getSetByName(setName)?.qrList.find(qr => typeof label === 'number' ? qr.id === label : qr.label === label);
  }
  requireQr(setName: string, label: string | number): QuickReply {
    const qr = this.getQrByLabel(setName, label);
    if (!qr) throw new Error(`No quick reply with label "${label}" in set "${setName}" found.`);
    return qr;
  }
  executeQuickReplyByIndex(index: number): Promise<string> { return this.host.executeIndex(index); }
  executeQuickReply(setName: string, label: string | number, args: Record<string, string> = {}, options: any = {}): Promise<string> {
    return this.host.execute(this.requireSet(setName), this.requireQr(setName, label), args, options);
  }
  private changeConfig(config: QuickReplyConfig | undefined, name: string, mode: 'toggle' | 'on' | 'off', isVisible = true): void {
    if (!config) return; // ST's chat API is a no-op before a chat is opened.
    this.requireSet(name);
    const found = config.setList.some(link => link.set === name);
    if (mode === 'off' || (mode === 'toggle' && found)) config.setList = config.setList.filter(link => link.set !== name);
    else if (!found) config.setList.push({ set: name, isVisible });
    this.configChanged();
  }
  toggleGlobalSet(name: string, visible = true): void { this.changeConfig(this.host.globalConfig(), name, 'toggle', visible); }
  addGlobalSet(name: string, visible = true): void { this.changeConfig(this.host.globalConfig(), name, 'on', visible); }
  removeGlobalSet(name: string): void { this.changeConfig(this.host.globalConfig(), name, 'off'); }
  toggleChatSet(name: string, visible = true): void { this.changeConfig(this.host.chatConfig(), name, 'toggle', visible); }
  addChatSet(name: string, visible = true): void { this.changeConfig(this.host.chatConfig(), name, 'on', visible); }
  removeChatSet(name: string): void { this.changeConfig(this.host.chatConfig(), name, 'off'); }

  createQuickReply(setName: string, label = '', props: Partial<QuickReply> = {}): QuickReply {
    const set = this.requireSet(setName);
    const supplied = Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined));
    const qr = addQuickReply(set, { icon: '', showLabel: false, title: '', isHidden: false,
      executeOnStartup: false, executeOnUser: false, executeOnAi: false, executeOnChatChange: false,
      executeOnGroupMemberDraft: false, executeOnNewChat: false, executeBeforeGeneration: false, automationId: '',
      ...supplied, label });
    this.save(set); return qr;
  }
  updateQuickReply(setName: string, label: string | number, props: Partial<QuickReply> & { newLabel?: string } = {}): QuickReply {
    const set = this.requireSet(setName), qr = this.requireQr(setName, label);
    const { newLabel, id: _id, label: _label, ...patch } = props;
    Object.assign(qr, Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)));
    if (newLabel !== undefined) qr.label = newLabel;
    this.save(set); return qr;
  }
  deleteQuickReply(setName: string, label: string | number): void {
    const set = this.requireSet(setName), qr = this.requireQr(setName, label);
    set.qrList.splice(set.qrList.indexOf(qr), 1); this.save(set);
  }
  createContextItem(setName: string, label: string | number, contextSetName: string, isChained = false): void {
    const qr = this.requireQr(setName, label); this.requireSet(contextSetName);
    (qr.contextList ??= []).push({ set: contextSetName, isChained }); this.save(this.requireSet(setName));
  }
  deleteContextItem(setName: string, label: string | number, contextSetName: string): void {
    const qr = this.requireQr(setName, label); this.requireSet(contextSetName);
    const index = qr.contextList?.findIndex(link => link.set === contextSetName) ?? -1;
    if (index >= 0) qr.contextList!.splice(index, 1); this.save(this.requireSet(setName));
  }
  clearContextMenu(setName: string, label: string | number): void {
    this.requireQr(setName, label).contextList = []; this.save(this.requireSet(setName));
  }
  async createSet(name: string, props: Partial<QuickReplySet> = {}): Promise<QuickReplySet> {
    const fresh = normalizeQuickReplySet({ name, qrList: [], disableSend: props.disableSend ?? false,
      placeBeforeInput: props.placeBeforeInput ?? false, injectInput: props.injectInput ?? false });
    const existing = this.getSetByName(name);
    if (existing) Object.assign(existing, fresh);
    else { this.host.sets.push(fresh); this.host.sets.sort((a, b) => a.name.localeCompare(b.name)); }
    const set = existing ?? fresh; this.save(set); await this.whenIdle(); return set;
  }
  async updateSet(name: string, props: Partial<QuickReplySet> = {}): Promise<QuickReplySet> {
    const set = this.requireSet(name);
    // ST resets omitted set flags to false (reply updates preserve omitted fields).
    Object.assign(set, { disableSend: props.disableSend ?? false, placeBeforeInput: props.placeBeforeInput ?? false, injectInput: props.injectInput ?? false });
    this.save(set); await this.whenIdle(); return set;
  }
  async deleteSet(name: string): Promise<void> {
    this.requireSet(name);
    this.enqueue(() => this.host.deleteSet(name)); await this.whenIdle();
  }
  listSets(): string[] { return this.host.sets.map(set => set.name); }
  listGlobalSets(): string[] { return this.host.globalConfig().setList.map(link => link.set); }
  listChatSets(): string[] { return this.host.chatConfig()?.setList.map(link => link.set) ?? []; }
  listQuickReplies(setName: string): string[] { return this.requireSet(setName).qrList.map(qr => qr.label); }
  listAutomationIds(): string[] { return [...new Set(this.host.sets.flatMap(set => set.qrList.map(qr => qr.automationId)).filter((id): id is string => !!id))]; }
}
