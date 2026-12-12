/**
 * Lyra's own UI text (her permission questions, mode, rewind), in English with Chinese added the way
 * SillyTavern extensions add theirs: addLocaleData for the page's language, then its `t` tag. Text for
 * the model stays English.
 */
import { ctx } from './env';

const ZH_CN: Record<string, string> = {
  'Yes': '是',
  'Yes, and don\'t ask again in this chat to ${0}': '是，并且本聊天内不再询问：${0}',
  'Yes, and don\'t ask again for ${0} in this folder': '是，并且在这个文件夹里不再询问 ${0}',
  'Yes, and don\'t ask again for ${0}': '是，并且不再询问 ${0}',
  'Kept as Lyra\'s rules for this folder; see /permissions': '保存为 Lyra 在这个文件夹的规则；用 /permissions 查看',
  'Kept as Lyra\'s rules; see /permissions': '保存为 Lyra 的规则；用 /permissions 查看',
  'Kept with this chat; see /permissions': '保存在这个聊天里；用 /permissions 查看',
  'Ask before edits': '修改前询问',
  'Accept edits': '自动接受修改',
  'Plan mode': '计划模式',
  'Bypass permissions': '跳过权限',
  'Lyra\'s permission mode: ${0}. Click or Shift+Tab to switch': 'Lyra 的权限模式：${0}。点击或 Shift+Tab 切换',
  'Lyra: ${0}': 'Lyra：${0}',
  'Lyra\'s permissions': 'Lyra 的权限',
  'Mode': '模式',
  'Rules': '规则',
  'This folder': '这个文件夹',
  'Everywhere': '所有地方',
  'Allowed in this chat': '本聊天允许',
  'None': '无',
  'Allow': '允许',
  'Deny': '拒绝',
  'Allow in this folder': '在这个文件夹允许',
  'Deny in this folder': '在这个文件夹拒绝',
  'Allow everywhere': '在所有地方允许',
  'Deny everywhere': '在所有地方拒绝',
  'Add': '添加',
  'Remove': '删除',
  'Not a rule: ${0}': '不是规则：${0}',
  'Rules work like Claude Code\'s: an allow rule is not asked about, a deny rule is refused in every mode. Bash(npm run test:*) by prefix; Read(…) and Edit(…) by path, relative to the folder; WebFetch(domain:…), WebSearch, SlashCommand(/…), Lorebook(…), Preset(…), Character(…), PlayTest(…), Plugin(…), Messages; a name may hold *. What myTavern allows Lyra is in the Agent panel.':
    '规则和 Claude Code 的一样：允许的规则不再询问，拒绝的规则在任何模式下都拒绝。Bash(npm run test:*) 按前缀；Read(…) 和 Edit(…) 按路径，相对于文件夹；WebFetch(domain:…)、WebSearch、SlashCommand(/…)、Lorebook(…)、Preset(…)、Character(…)、PlayTest(…)、Plugin(…)、Messages；名字里可以用 *。myTavern 允许 Lyra 做什么，在「智能体」面板里。',
  'Lyra\'s plan': 'Lyra 的计划',
  'Approve, accept edits automatically': '批准，自动接受修改',
  'Approve, ask before edits': '批准，修改前询问',
  'Keep planning': '继续计划',
  'What to change in the plan (optional)': '计划要改什么（可选）',
  'Rewind': '回退',
  'Rewind to which message?': '回退到哪条消息？',
  'No message of yours to rewind to.': '没有可以回退到的你的消息。',
  'Stop the reply first.': '先停止回复。',
  'Rewind to this message': '回退到这条消息',
  'Conversation: the ${0} messages from this one on are deleted, and its text goes back into the input box.': '对话：从这条开始的 ${0} 条消息会被删除，它的文字放回输入框。',
  'Code: the files Lyra changed from here on go back to how they were before:': '代码：从这里开始 Lyra 改过的文件恢复到之前的样子：',
  'Lyra changed no files on this computer from here on.': '从这里开始 Lyra 没有改过这台电脑上的文件。',
  'Changes made by commands are not kept and are not rewound.': '命令做的改动没有保存，不会回退。',
  'Code and conversation': '代码和对话',
  'Conversation only': '只回退对话',
  'Code only': '只回退代码',
  'Cancel': '取消',
  'Also put back the files changed since': '也恢复之后又被改过的文件',
  'changed since: left as it is unless you check the box below': '之后又被改过：不动，除非勾选下面的选项',
  'made by Lyra: deleted': 'Lyra 新建的：删除',
  'deleted by Lyra: brought back': 'Lyra 删除的：恢复',
  'put back as it was': '恢复原样',
  'moved back to ${0}': '移回 ${0}',
  'not moved back to ${0}': '没有移回 ${0}',
  'rewind': '回退',
  'Some files could not be put back:': '有些文件没能恢复：',
  'Files put back; ${0} changed since were left as they are.': '文件已恢复；${0} 个之后又被改过的没有动。',
  'Files put back.': '文件已恢复。',
};

const ZH_TW: Record<string, string> = {
  'Yes': '是',
  'Yes, and don\'t ask again in this chat to ${0}': '是，並且本聊天內不再詢問：${0}',
  'Yes, and don\'t ask again for ${0} in this folder': '是，並且在這個資料夾裡不再詢問 ${0}',
  'Yes, and don\'t ask again for ${0}': '是，並且不再詢問 ${0}',
  'Kept as Lyra\'s rules for this folder; see /permissions': '儲存為 Lyra 在這個資料夾的規則；用 /permissions 查看',
  'Kept as Lyra\'s rules; see /permissions': '儲存為 Lyra 的規則；用 /permissions 查看',
  'Kept with this chat; see /permissions': '儲存在這個聊天裡；用 /permissions 查看',
  'Ask before edits': '修改前詢問',
  'Accept edits': '自動接受修改',
  'Plan mode': '計畫模式',
  'Bypass permissions': '略過權限',
  'Lyra\'s permission mode: ${0}. Click or Shift+Tab to switch': 'Lyra 的權限模式：${0}。點擊或 Shift+Tab 切換',
  'Lyra: ${0}': 'Lyra：${0}',
  'Lyra\'s permissions': 'Lyra 的權限',
  'Mode': '模式',
  'Rules': '規則',
  'This folder': '這個資料夾',
  'Everywhere': '所有地方',
  'Allowed in this chat': '本聊天允許',
  'None': '無',
  'Allow': '允許',
  'Deny': '拒絕',
  'Allow in this folder': '在這個資料夾允許',
  'Deny in this folder': '在這個資料夾拒絕',
  'Allow everywhere': '在所有地方允許',
  'Deny everywhere': '在所有地方拒絕',
  'Add': '新增',
  'Remove': '刪除',
  'Not a rule: ${0}': '不是規則：${0}',
  'Rules work like Claude Code\'s: an allow rule is not asked about, a deny rule is refused in every mode. Bash(npm run test:*) by prefix; Read(…) and Edit(…) by path, relative to the folder; WebFetch(domain:…), WebSearch, SlashCommand(/…), Lorebook(…), Preset(…), Character(…), PlayTest(…), Plugin(…), Messages; a name may hold *. What myTavern allows Lyra is in the Agent panel.':
    '規則和 Claude Code 的一樣：允許的規則不再詢問，拒絕的規則在任何模式下都拒絕。Bash(npm run test:*) 按前綴；Read(…) 和 Edit(…) 按路徑，相對於資料夾；WebFetch(domain:…)、WebSearch、SlashCommand(/…)、Lorebook(…)、Preset(…)、Character(…)、PlayTest(…)、Plugin(…)、Messages；名字裡可以用 *。myTavern 允許 Lyra 做什麼，在「智慧體」面板裡。',
  'Lyra\'s plan': 'Lyra 的計畫',
  'Approve, accept edits automatically': '批准，自動接受修改',
  'Approve, ask before edits': '批准，修改前詢問',
  'Keep planning': '繼續計畫',
  'What to change in the plan (optional)': '計畫要改什麼（可選）',
  'Rewind': '回退',
  'Rewind to which message?': '回退到哪則訊息？',
  'No message of yours to rewind to.': '沒有可以回退到的你的訊息。',
  'Stop the reply first.': '先停止回覆。',
  'Rewind to this message': '回退到這則訊息',
  'Conversation: the ${0} messages from this one on are deleted, and its text goes back into the input box.': '對話：從這則開始的 ${0} 則訊息會被刪除，它的文字放回輸入框。',
  'Code: the files Lyra changed from here on go back to how they were before:': '程式碼：從這裡開始 Lyra 改過的檔案恢復到之前的樣子：',
  'Lyra changed no files on this computer from here on.': '從這裡開始 Lyra 沒有改過這台電腦上的檔案。',
  'Changes made by commands are not kept and are not rewound.': '命令做的改動沒有儲存，不會回退。',
  'Code and conversation': '程式碼和對話',
  'Conversation only': '只回退對話',
  'Code only': '只回退程式碼',
  'Cancel': '取消',
  'Also put back the files changed since': '也恢復之後又被改過的檔案',
  'changed since: left as it is unless you check the box below': '之後又被改過：不動，除非勾選下面的選項',
  'made by Lyra: deleted': 'Lyra 新建的：刪除',
  'deleted by Lyra: brought back': 'Lyra 刪除的：恢復',
  'put back as it was': '恢復原樣',
  'moved back to ${0}': '移回 ${0}',
  'not moved back to ${0}': '沒有移回 ${0}',
  'rewind': '回退',
  'Some files could not be put back:': '有些檔案沒能恢復：',
  'Files put back; ${0} changed since were left as they are.': '檔案已恢復；${0} 個之後又被改過的沒有動。',
  'Files put back.': '檔案已恢復。',
};

/** Add Lyra's strings for the page's language (only that one is kept). */
export function installStrings(): void {
  const c = ctx();
  c.addLocaleData?.('zh-cn', ZH_CN);
  c.addLocaleData?.('zh-tw', ZH_TW);
}

/** The page's text for `key` (a template's ${n} filled in): t`Lyra: ${mode}`. */
export function t(strings: TemplateStringsArray | string, ...values: unknown[]): string {
  const tag = ctx().t;
  if (tag) return tag(strings, ...values);
  if (typeof strings === 'string') return strings;
  return strings.reduce((out, s, i) => out + s + (i < values.length ? String(values[i]) : ''), '');
}

/** `text` safe in HTML. */
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
