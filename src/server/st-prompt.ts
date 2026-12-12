/**
 * SillyTavern's prompt post-processing (src/prompt-converters.js postProcessPrompt / mergeMessages) on OpenAI-shaped
 * chat messages, for ST's `/api/backends/chat-completions/process`, which extensions call with their own messages.
 */
import crypto from 'node:crypto';
import { PROMPT_PLACEHOLDER } from '../core/prompt/postprocess';

/** ST constants PROMPT_PROCESSING_TYPE */
export const PROMPT_PROCESSING_TYPE = {
  NONE: '',
  /** @deprecated ST's old name of MERGE */
  CLAUDE: 'claude',
  MERGE: 'merge',
  MERGE_TOOLS: 'merge_tools',
  SEMI: 'semi',
  SEMI_TOOLS: 'semi_tools',
  STRICT: 'strict',
  STRICT_TOOLS: 'strict_tools',
  SINGLE: 'single',
} as const;

/** ST's PromptNames (getPromptNames): the names the merge puts before messages. */
export interface PromptNames {
  charName: string;
  userName: string;
  groupNames: string[];
  startsWithGroupName: (message: string) => boolean;
}

/** ST getPromptNames over a request body (`char_name`, `user_name`, `group_names`). */
export function promptNames(body: Record<string, unknown>): PromptNames {
  const groupNames = Array.isArray(body.group_names) ? body.group_names.map(String) : [];
  return {
    charName: String(body.char_name || ''),
    userName: String(body.user_name || ''),
    groupNames,
    startsWithGroupName: message => groupNames.some(name => message.startsWith(`${name}: `)),
  };
}

type Message = Record<string, any>;

/** ST mergeMessages: names into the text, same-role neighbours squashed, as the options say. Changes `messages`. */
export function mergeMessages(messages: Message[], names: PromptNames, { strict = false, placeholders = false, single = false, tools = false } = {}): Message[] {
  const merged: Message[] = [];
  const contentTokens = new Map<string, unknown>();
  for (const message of messages) {
    if (!message.content) message.content = '';
    // parts flattened to text, each image, video or audio part kept aside under a random token
    if (Array.isArray(message.content)) {
      message.content = message.content.map((content: any) => {
        if (content.type === 'text') return content.text;
        if (['image_url', 'video_url', 'audio_url'].includes(content.type)) {
          const token = crypto.randomBytes(32).toString('base64');
          contentTokens.set(token, content);
          return token;
        }
        return '';
      }).join('\n\n');
    }
    if (message.role === 'system' && message.name === 'example_assistant') {
      if (names.charName && !message.content.startsWith(`${names.charName}: `) && !names.startsWithGroupName(message.content)) message.content = `${names.charName}: ${message.content}`;
    }
    if (message.role === 'system' && message.name === 'example_user') {
      if (names.userName && !message.content.startsWith(`${names.userName}: `)) message.content = `${names.userName}: ${message.content}`;
    }
    if (message.name && message.role !== 'system') {
      if (!message.content.startsWith(`${message.name}: `)) message.content = `${message.name}: ${message.content}`;
    }
    if (message.role === 'tool' && !tools) message.role = 'user';
    if (single) {
      if (message.role === 'assistant' && names.charName && !message.content.startsWith(`${names.charName}: `) && !names.startsWithGroupName(message.content)) message.content = `${names.charName}: ${message.content}`;
      if (message.role === 'user' && names.userName && !message.content.startsWith(`${names.userName}: `)) message.content = `${names.userName}: ${message.content}`;
      message.role = 'user';
    }
    delete message.name;
    if (!tools) {
      delete message.tool_calls;
      delete message.tool_call_id;
    }
  }
  for (const message of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === message.role && message.content && message.role !== 'tool') last.content += '\n\n' + message.content;
    else merged.push(message);
  }
  if (merged.length === 0) merged.unshift({ role: 'user', content: PROMPT_PLACEHOLDER });
  if (contentTokens.size > 0) {
    for (const message of merged) {
      if (![...contentTokens.keys()].some(token => message.content.includes(token))) continue;
      const parts: any[] = [];
      for (const content of message.content.split('\n\n')) {
        if (contentTokens.has(content)) parts.push(contentTokens.get(content));
        else if (parts.length > 0 && parts[parts.length - 1].type === 'text') parts[parts.length - 1].text += `\n\n${content}`;
        else parts.push({ type: 'text', text: content });
      }
      message.content = parts;
    }
  }
  if (strict) {
    // system messages past the first become user messages
    for (let i = 1; i < merged.length; i++) if (merged[i].role === 'system') merged[i].role = 'user';
    if (merged.length && placeholders) {
      if (merged[0].role === 'system' && (merged.length === 1 || merged[1].role !== 'user')) merged.splice(1, 0, { role: 'user', content: PROMPT_PLACEHOLDER });
      else if (merged[0].role !== 'system' && merged[0].role !== 'user') merged.unshift({ role: 'user', content: PROMPT_PLACEHOLDER });
    }
    return mergeMessages(merged, names, { strict: false, placeholders, single: false, tools });
  }
  return merged;
}

/** ST postProcessPrompt: the messages as the processing type makes them (unchanged for none or an unknown type). */
export function postProcessPrompt(messages: Message[], type: string, names: PromptNames): Message[] {
  const T = PROMPT_PROCESSING_TYPE;
  switch (type) {
    case T.MERGE:
    case T.CLAUDE:
      return mergeMessages(messages, names, { strict: false, placeholders: false, single: false, tools: false });
    case T.MERGE_TOOLS:
      return mergeMessages(messages, names, { strict: false, placeholders: false, single: false, tools: true });
    case T.SEMI:
      return mergeMessages(messages, names, { strict: true, placeholders: false, single: false, tools: false });
    case T.SEMI_TOOLS:
      return mergeMessages(messages, names, { strict: true, placeholders: false, single: false, tools: true });
    case T.STRICT:
      return mergeMessages(messages, names, { strict: true, placeholders: true, single: false, tools: false });
    case T.STRICT_TOOLS:
      return mergeMessages(messages, names, { strict: true, placeholders: true, single: false, tools: true });
    case T.SINGLE:
      return mergeMessages(messages, names, { strict: true, placeholders: false, single: true, tools: false });
    default:
      return messages;
  }
}
