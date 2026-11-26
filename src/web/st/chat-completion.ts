/**
 * ST openai.js's Message, MessageCollection and ChatCompletion: the messages of a Chat Completion request
 * within a token budget, as extensions build one themselves (Tavern Helper's generateRaw). Tokens are
 * counted with the selected tokenizer.
 */
import { countTokensAsync } from './token-counts';
import { oaiSettings } from './openai-prompt';

/** ST countTokensOpenAIAsync for one message: its fields' tokens and the per-message overhead. */
async function countMessageAsync(message: Record<string, unknown>): Promise<number> {
  let tokens = 3;
  for (const value of Object.values(message)) {
    if (typeof value === 'string' && value) tokens += await countTokensAsync(value);
    else if (Array.isArray(value)) for (const part of value) if (part?.type === 'text' && part.text) tokens += await countTokensAsync(String(part.text));
  }
  return tokens;
}

/** Thrown by ChatCompletion when a requested prompt couldn't be found. */
export class IdentifierNotFoundError extends Error {
  constructor(identifier: string) {
    super(`Identifier ${identifier} not found.`);
    this.name = 'IdentifierNotFoundError';
  }
}

/** Thrown by ChatCompletion when the token budget is unexpectedly exceeded */
export class TokenBudgetExceededError extends Error {
  constructor(identifier = '') {
    super(`Token budged exceeded. Message: ${identifier}`);
    this.name = 'TokenBudgetExceeded';
  }
}

const isDataURL = (value: string) => /^data:[^;,]+(;[^,]+)?,/.test(value);
const imageSize = (dataUrl: string) => new Promise<{ width: number; height: number }>((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve({ width: image.width, height: image.height });
  image.onerror = () => reject(new Error('Could not read the image'));
  image.src = dataUrl;
});

/** A picture, video or sound as a data URL (fetched when it's a link); null when it can't be read. */
async function toDataUrl(url: string): Promise<string | null> {
  if (isDataURL(url)) return url;
  try {
    const response = await fetch(url, { method: 'GET', cache: 'force-cache' });
    if (!response.ok) throw new Error('Failed to fetch media');
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    console.error('Media adding skipped', error);
    return null;
  }
}

/** ST Message: one Chat Completion message with its token count. Make it with createAsync. */
export class Message {
  static tokensPerImage = 85;
  tokens: number;
  identifier: string;
  role: string;
  content: any;
  name?: string;
  tool_call: unknown = null;
  tool_calls?: any[];
  signature: string | null = null;
  reasoning: string | null = null;

  constructor(role: string, content: any, identifier: string) {
    this.identifier = identifier;
    this.role = role;
    this.content = content;
    if (!this.role) {
      console.log(`Message role not set, defaulting to 'system' for identifier '${this.identifier}'`);
      this.role = 'system';
    }
    this.tokens = 0;
  }

  static async createAsync(role: string, content: any, identifier: string): Promise<Message> {
    const message = new Message(role, content, identifier);
    if (typeof message.content === 'string' && message.content.length > 0) message.tokens = await countMessageAsync({ role: message.role, content: message.content });
    return message;
  }

  async setToolCalls(invocations: any[], includeSignature: boolean, includeReasoning = false): Promise<void> {
    this.tool_calls = invocations.map(i => ({
      id: i.id,
      type: 'function',
      function: { arguments: i.parameters, name: i.name },
      ...(includeSignature && i.signature ? { signature: i.signature } : {}),
    }));
    const fallbackReasoning = invocations.find(i => typeof i.reasoning === 'string' && i.reasoning.length > 0)?.reasoning || null;
    this.reasoning = includeReasoning ? fallbackReasoning : null;
    this.tokens = await countMessageAsync({ role: this.role, tool_calls: JSON.stringify(this.tool_calls), ...(this.reasoning ? { reasoning: this.reasoning } : {}) });
  }

  async setName(name: string): Promise<void> {
    this.name = name;
    this.tokens = await countMessageAsync({ role: this.role, content: this.content, name: this.name });
  }

  ensureContentIsArray(): any[] {
    const textContent = this.content;
    if (!Array.isArray(this.content)) {
      this.content = [];
      if (typeof textContent === 'string') this.content.push({ type: 'text', text: textContent });
    }
    return this.content;
  }

  async addImage(image: string): Promise<void> {
    this.content = this.ensureContentIsArray();
    const data = await toDataUrl(image);
    if (!data) return;
    const quality = oaiSettings.inline_image_quality || 'auto';
    this.content.push({ type: 'image_url', image_url: { url: data, detail: quality } });
    try {
      this.tokens += await this.getImageTokenCost(data, quality);
    } catch (error) {
      this.tokens += Message.tokensPerImage;
      console.error('Failed to get image token cost', error);
    }
  }

  async addVideo(video: string): Promise<void> {
    this.content = this.ensureContentIsArray();
    const data = await toDataUrl(video);
    if (!data) return;
    this.content.push({ type: 'video_url', video_url: { url: data, detail: oaiSettings.inline_image_quality || 'auto' } });
    // ST's estimate without the duration: a ~40 second video at 263 tokens a second
    this.tokens += 263 * 40;
  }

  async addAudio(audio: string): Promise<void> {
    this.content = this.ensureContentIsArray();
    const data = await toDataUrl(audio);
    if (!data) return;
    this.content.push({ type: 'audio_url', audio_url: { url: data } });
    // ST's estimate without the duration: ~5 minutes at 32 tokens a second
    this.tokens += 32 * 300;
  }

  /** OpenAI's token cost of a picture */
  async getImageTokenCost(dataUrl: string, quality: string): Promise<number> {
    if (quality === 'low') return Message.tokensPerImage;
    const size = await imageSize(dataUrl);
    if (quality === 'auto' && size.width <= 512 && size.height <= 512) return Message.tokensPerImage;
    const scale = 2048 / Math.min(size.width, size.height);
    const scaledWidth = Math.round(size.width * scale);
    const scaledHeight = Math.round(size.height * scale);
    const finalScale = 768 / Math.min(scaledWidth, scaledHeight);
    const finalWidth = Math.round(scaledWidth * finalScale);
    const finalHeight = Math.round(scaledHeight * finalScale);
    return Math.ceil(finalWidth / 512) * Math.ceil(finalHeight / 512) * 170 + 85;
  }

  static fromPromptAsync(prompt: { role: string; content: any; identifier: string }): Promise<Message> {
    return Message.createAsync(prompt.role, prompt.content, prompt.identifier);
  }

  getTokens(): number { return this.tokens; }
}

/** ST MessageCollection: messages (and collections) under one identifier. */
export class MessageCollection {
  collection: Array<Message | MessageCollection> = [];
  identifier: string;

  constructor(identifier: string, ...items: Array<Message | MessageCollection>) {
    for (const item of items) {
      if (!(item instanceof Message || item instanceof MessageCollection)) throw new Error('Only Message and MessageCollection instances can be added to MessageCollection');
    }
    this.collection.push(...items);
    this.identifier = identifier;
  }

  getChat(): any[] {
    return this.collection.reduce((acc: any[], message: any) => {
      if (message.content || message.tool_calls) {
        acc.push({
          role: message.role,
          content: message.content,
          ...(message.name && { name: message.name }),
          ...(message.tool_calls && { tool_calls: message.tool_calls }),
          ...(message.role === 'tool' && { tool_call_id: message.identifier }),
          ...(message.signature && { signature: message.signature }),
          ...(message.reasoning && { reasoning: message.reasoning }),
        });
      }
      return acc;
    }, []);
  }

  getCollection() { return this.collection; }
  add(item: Message | MessageCollection) { this.collection.push(item); }
  getItemByIdentifier(identifier: string) { return this.collection.find(item => item?.identifier === identifier); }
  hasItemWithIdentifier(identifier: string) { return this.collection.some(message => message.identifier === identifier); }
  getTokens(): number { return this.collection.reduce((tokens, message) => tokens + message.getTokens(), 0); }
  flatten(): Message[] {
    return this.collection.reduce((acc: Message[], message) => {
      if (message instanceof MessageCollection) acc.push(...message.flatten());
      else acc.push(message);
      return acc;
    }, []);
  }
}

/** ST ChatCompletion: the messages of a Chat Completion request within a token budget. */
export class ChatCompletion {
  tokenBudget = 0;
  messages = new MessageCollection('root');
  loggingEnabled = false;
  overriddenPrompts: string[] = [];

  /** Joins consecutive system messages that have no name. */
  async squashSystemMessages(): Promise<void> {
    const excludeList = ['newMainChat', 'newChat', 'groupNudge'];
    this.messages.collection = this.messages.flatten();
    let lastMessage: Message | null = null;
    const squashedMessages: Message[] = [];
    const shouldSquash = (message: Message) => !excludeList.includes(message.identifier) && message.role === 'system' && !message.name;
    for (const message of this.messages.collection as Message[]) {
      // empty system messages are left out
      if (message.role === 'system' && !message.content) continue;
      if (shouldSquash(message) && lastMessage && shouldSquash(lastMessage)) {
        lastMessage.content += '\n' + message.content;
        lastMessage.tokens = await countMessageAsync({ role: lastMessage.role, content: lastMessage.content });
      } else {
        squashedMessages.push(message);
        lastMessage = message;
      }
    }
    this.messages.collection = squashedMessages;
  }

  getMessages() { return this.messages; }

  setTokenBudget(context: number, response: number): void {
    this.log(`Prompt tokens: ${context}`);
    this.log(`Completion tokens: ${response}`);
    this.tokenBudget = context - response;
    this.log(`Token budget: ${this.tokenBudget}`);
  }

  add(collection: MessageCollection, position: number | null = null): this {
    this.validateMessageCollection(collection);
    this.checkTokenBudget(collection, collection.identifier);
    if (null !== position && -1 !== position) this.messages.collection[position] = collection;
    else this.messages.collection.push(collection);
    this.decreaseTokenBudgetBy(collection.getTokens());
    this.log(`Added ${collection.identifier}. Remaining tokens: ${this.tokenBudget}`);
    return this;
  }

  insertAtStart(message: Message, identifier: string) { this.insert(message, identifier, 'start'); }
  insertAtEnd(message: Message, identifier: string) { this.insert(message, identifier, 'end'); }

  insert(message: Message, identifier: string, position: 'start' | 'end' | number = 'end'): void {
    this.validateMessage(message);
    this.checkTokenBudget(message, message.identifier);
    const index = this.findMessageIndex(identifier);
    if (message.content || message.tool_calls) {
      const target = (this.messages.collection[index] as MessageCollection).collection;
      if ('start' === position) target.unshift(message);
      else if ('end' === position) target.push(message);
      else if (typeof position === 'number') target.splice(position, 0, message);
      this.decreaseTokenBudgetBy(message.getTokens());
      this.log(`Inserted ${message.identifier} into ${identifier}. Remaining tokens: ${this.tokenBudget}`);
    }
  }

  removeLastFrom(identifier: string): void {
    const index = this.findMessageIndex(identifier);
    const message = (this.messages.collection[index] as MessageCollection).collection.pop();
    if (!message) {
      this.log(`No message to remove from ${identifier}`);
      return;
    }
    this.increaseTokenBudgetBy(message.getTokens());
    this.log(`Removed ${message.identifier} from ${identifier}. Remaining tokens: ${this.tokenBudget}`);
  }

  canAfford(message: Message | MessageCollection): boolean { return 0 <= this.tokenBudget - message.getTokens(); }
  canAffordAll(messages: Message[]): boolean { return 0 <= this.tokenBudget - messages.reduce((total, message) => total + message.getTokens(), 0); }
  has(identifier: string): boolean { return this.messages.hasItemWithIdentifier(identifier); }
  getTotalTokenCount(): number { return this.messages.getTokens(); }

  getChat(): any[] {
    const chat: any[] = [];
    for (const item of this.messages.collection) {
      if (item instanceof MessageCollection) chat.push(...item.getChat());
      else if (item instanceof Message && (item.content || item.tool_calls)) {
        chat.push({
          role: item.role,
          content: item.content,
          ...(item.name ? { name: item.name } : {}),
          ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
          ...(item.role === 'tool' ? { tool_call_id: item.identifier } : {}),
          ...(item.signature ? { signature: item.signature } : {}),
          ...(item.reasoning ? { reasoning: item.reasoning } : {}),
        });
      } else this.log(`Skipping invalid or empty message in collection: ${JSON.stringify(item)}`);
    }
    return chat;
  }

  log(output: string): void { if (this.loggingEnabled) console.log('[ChatCompletion] ' + output); }
  enableLogging(): void { this.loggingEnabled = true; }
  disableLogging(): void { this.loggingEnabled = false; }

  validateMessageCollection(collection: unknown): void {
    if (!(collection instanceof MessageCollection)) {
      console.log(collection);
      throw new Error('Argument must be an instance of MessageCollection');
    }
  }

  validateMessage(message: unknown): void {
    if (!(message instanceof Message)) {
      console.log(message);
      throw new Error('Argument must be an instance of Message');
    }
  }

  checkTokenBudget(message: Message | MessageCollection, identifier: string): void {
    if (!this.canAfford(message)) throw new TokenBudgetExceededError(identifier);
  }

  reserveBudget(message: Message | MessageCollection | number): void {
    this.decreaseTokenBudgetBy(typeof message === 'number' ? message : message.getTokens());
  }

  freeBudget(message: Message | MessageCollection): void { this.increaseTokenBudgetBy(message.getTokens()); }
  increaseTokenBudgetBy(tokens: number): void { this.tokenBudget += tokens; }
  decreaseTokenBudgetBy(tokens: number): void { this.tokenBudget -= tokens; }

  findMessageIndex(identifier: string): number {
    const index = this.messages.collection.findIndex(item => item?.identifier === identifier);
    if (index < 0) throw new IdentifierNotFoundError(identifier);
    return index;
  }

  setOverriddenPrompts(list: string[]): void { this.overriddenPrompts = list; }
  getOverriddenPrompts(): string[] { return this.overriddenPrompts ?? []; }
}
