/**
 * The ST module shim's coverage for the exports myTavern now implements: importing the served modules
 * must not leave them as stubs, and the values must behave like ST's.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-modules');

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
child.stderr.on('data', d => process.stderr.write('[server] ' + d));
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 30000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const group = await fetch(`${url}/api/groups`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'ModGroup', members: ['RefactorTest.png'], disabled_members: [], activation_strategy: 1, chats: [], chat_id: '' }),
  }).then(r => r.json());

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(ctx.characters.findIndex(c => c.avatar === 'RefactorTest.png'));
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });

  const result = await page.evaluate(async groupId => {
    const ctx = window.SillyTavern.getContext();
    const persona = (await ctx.executeSlashCommandsWithOptions('/persona-create name=ModPersona select=true')).pipe;
    const utils = await import('/scripts/utils.js');
    const script = await import('/script.js');
    const vars = await import('/scripts/variables.js');
    const groups = await import('/scripts/group-chats.js');
    const tags = await import('/scripts/tags.js');
    const personas = await import('/scripts/personas.js');
    const slash = await import('/scripts/slash-commands.js');
    const chats = await import('/scripts/chats.js');
    const power = await import('/scripts/power-user.js');
    const openai = await import('/scripts/openai.js');
    const tokenizers = await import('/scripts/tokenizers.js');
    const regexEngine = await import('/scripts/extensions/regex/engine.js');
    const wi = await import('/scripts/world-info.js');
    const secrets = await import('/scripts/secrets.js');
    const stopwatch = new utils.Stopwatch(1000);
    let ticks = 0;
    await stopwatch.tick(() => { ticks++; });
    stopwatch.lastAction = 0;
    await stopwatch.tick(() => { ticks++; });
    const limiter = new utils.RateLimiter(150);
    const started = Date.now();
    await limiter.waitForResolve();
    await limiter.waitForResolve();
    await limiter.waitForResolve();
    const waited = Date.now() - started;
    vars.addLocalVariable('n', 2);
    vars.incrementLocalVariable('n');
    vars.setLocalVariable('num', '42');
    vars.setGlobalVariable('g', ''); // global variables live in settings, which outlast a run of this fixture
    vars.addGlobalVariable('g', 5);
    vars.decrementGlobalVariable('g', 2);
    // ST's index writes, array pushes and string appends
    vars.setLocalVariable('inv', '["a","b"]');
    vars.setLocalVariable('inv', 'sword', { index: 2 });
    vars.setLocalVariable('obj', 'x', { index: 'k' });
    vars.addLocalVariable('inv', 'shield');
    vars.setLocalVariable('log', 'ab');
    vars.addLocalVariable('log', 'c');
    const tagAdded = tags.addTagsToEntity({ id: 'tag-1', name: 'Fav' }, 'RefactorTest.png');
    const tagList = tags.getTagsList('RefactorTest.png').map(t => t.name);
    const tagRemoved = tags.removeTagFromEntity({ id: 'tag-1', name: 'Fav' }, 'RefactorTest.png');
    const probe = document.createElement('div');
    document.body.append(probe);
    utils.setDatasetProperty(probe, 'chid', 3);
    // what LittleWhiteBox reads: the prompts of a position joined as ST joins them, the deepest injection depth,
    // the reload mutex and the regex engine's substitution modes
    ctx.setExtensionPrompt('probe_b', 'second {{user}}', 1, 2, false, 0);
    ctx.setExtensionPrompt('probe_a', ' first ', 1, 2, false, 0);
    ctx.setExtensionPrompt('probe_c', 'other depth', 1, 3, false, 0);
    const mutex = await import('/scripts/util/SimpleMutex.js');
    const held = new mutex.SimpleMutex(() => new Promise(resolve => setTimeout(resolve, 50)));
    const first = held.update(), busy = held.isBusy;
    await held.update(); const stillBusy = held.isBusy; await first;
    const littleWhiteBox = {
      joined: await script.getExtensionPrompt(1, 2), plain: await script.getExtensionPrompt(1, 2, ' | ', undefined, false), none: await script.getExtensionPrompt(2),
      maxDepth: script.getExtensionPromptMaxDepth(), reload: [typeof script.reloadChatMutex.update, script.reloadChatMutex.isBusy],
      mutex: [busy, stillBusy, held.isBusy], substitute: regexEngine.substitute_find_regex,
    };
    for (const name of ['probe_a', 'probe_b', 'probe_c']) ctx.setExtensionPrompt(name, '', 1, 2);
    return {
      littleWhiteBox,
      missing: globalThis.__myTavernMissingExports ?? {},
      utils: {
        incrementString: utils.incrementString('file9'),
        parseJson: utils.parseStringArray('["x","y"]'),
        parseCsv: utils.parseStringArray('a, b'),
        range: utils.stringToRange('2-5'),
        normalize: utils.normalizeArray([' a ', 'a', 'b']),
        number: utils.convertValueType('5', 'number'),
        base64: utils.convertTextToBase64('hi'),
        stopwatch: stopwatch instanceof utils.Stopwatch,
        ticks,
        limiterWaited: waited,
        charIndex: utils.getCharIndex('RefactorTest'),
        foundChar: utils.findChar({ name: 'Refactor' })?.avatar,
        foundPersona: utils.findPersona('ModPersona')?.name,
        freeName: utils.getFreeName('X', name => name === 'X'),
        sameFile: utils.isSameFile({ name: 'a', size: 1, lastModified: 2 }, { name: 'a', size: 1, lastModified: 2 }),
        external: [utils.isExternalUrl('https://example.com/x'), utils.isExternalUrl('/api/x')],
        mimes: utils.supportedImageMimeTypes.includes('image/png'),
        thumb: utils.calculateThumbnailSize(400, 200, 100),
        optionId: utils.getSelect2OptionId('a b'),
        // ST: async, reads a Document (Readability for articles, else the text of the selector)
        readable: await utils.getReadableText(new DOMParser().parseFromString('<b>x</b>', 'text/html')),
        dataset: probe.dataset.chid,
        inViewport: utils.isElementInViewport(probe),
      },
      script: {
        context: script.getMaxContextTokens(),
        settings: !!script.getSettings(),
        stopping: Array.isArray(script.getStoppingStrings()),
        replaced: script.baseChatReplace('{{char}}/{{user}}', 'U', 'C'),
        details: script.getCurrentChatDetails(),
      },
      vars: {
        n: vars.getLocalVariable('n'),
        num: vars.getLocalVariable('num'),
        g: vars.getGlobalVariable('g'),
        exists: vars.existsLocalVariable('n'),
        afterDelete: (() => { vars.deleteLocalVariable('n'); return vars.existsLocalVariable('n'); })(),
        inv: JSON.parse(vars.getLocalVariable('inv')),
        obj: JSON.parse(vars.getLocalVariable('obj')),
        log: vars.getLocalVariable('log'),
      },
      groups: { names: groups.getGroupNames(), list: groups.getGroups().length, chat: await groups.getGroupChat(groupId) },
      tags: {
        added: tagAdded, list: tagList, removed: tagRemoved, after: tags.getTagsList('RefactorTest.png'),
        key: tags.getTagKeyForEntity({ avatar: 'RefactorTest.png' }),
        search: tags.searchCharByName('RefactorTest'),
        sorted: tags.sortTags([{ name: 'b', id: '2' }, { name: 'a', id: '1' }]).map(t => t.name),
        folder: [tags.TAG_FOLDER_DEFAULT_TYPE, tags.isBogusFolder({ folder_type: 'OPEN' }), tags.tag_filter_type.group_members_list],
      },
      personas: {
        positions: personas.persona_description_positions.NONE,
        avatars: personas.getUserAvatars(),
        hasNew: personas.getUserAvatars().includes(persona),
        connected: personas.getConnectedPersonas().length,
      },
      slash: {
        system: slash.generateSystemMessage('hello', 'note'),
        array: slash.validateArrayArgString('a, b'),
        named: slash.getNameAndAvatarForMessage({ name: 'X', original_avatar: 'x.png' }),
        narratorId: await slash.sendNarratorMessage('narrated'),
      },
      chats: {
        entity: chats.getCurrentEntityId(),
        notes: chats.formatCreatorNotes('one\ntwo'),
        attachments: chats.getDataBankAttachments(),
        hidden: await chats.hideChatMessage(0),
        hiddenAfter: window.SillyTavern.getContext().chat[0].is_system,
        shown: await chats.unhideChatMessage(0),
        shownAfter: window.SillyTavern.getContext().chat[0].is_system,
      },
      power: {
        presets: Array.isArray(power.context_presets),
        styles: Array.isArray(power.chat_styles),
        collapsed: power.collapseNewlines('a\n\n\n\nb'),
        characters: power.fuzzySearchCharacters('Refactor').map(c => c.name),
        worlds: power.fuzzySearchWorldInfo('Test'),
        stopping: power.getCustomStoppingStrings(),
        ephemeral: (() => {
          power.addEphemeralStoppingString('<EPHEMERAL>');
          const list = power.getCustomStoppingStrings();
          power.flushEphemeralStoppingStrings();
          return list.includes('<EPHEMERAL>');
        })(),
      },
      openai: {
        endpoint: openai.MINIMAX_ENDPOINT.GLOBAL,
        effort: openai.reasoning_effort_types.low,
        preset: !!openai.getChatCompletionPreset(),
        position: openai.getPromptPosition('main'),
        role: openai.getPromptRole('main'),
        signature: openai.isReasoningSignatureSupported(),
        parsed: openai.tryParseStreamingError('{"error":{"message":"boom"}}'),
        message: (() => { const m = new openai.Message('user', 'x', 'probe'); return { role: m.role, content: m.content }; })(),
      },
      scriptState: await (async () => {
        script.setCharacterId(0);
        script.setCharacterName('RenamedChar');
        const renamed = script.active_character?.data?.name;
        script.setActiveGroup({ id: 'g1' });
        const groupAfter = window.SillyTavern.getContext().groupId;
        script.setActiveGroup(null);
        const nextId = script.getNextMessageId();
        const ping = await script.pingServer();
        const updated = script.updateMessageElement(0, window.SillyTavern.getContext().chat[0]);
        script.renameCharacter(script.active_character, 'RefactorTest');
        return { chid: script.this_chid, renamed, groupAfter, nextId, ping, updated };
      })(),
      tokenizers: {
        available: tokenizers.getAvailableTokenizers().length > 0,
        roundtrip: await tokenizers.decodeTextTokens(tokenizers.tokenizers.OPENAI, await tokenizers.getTextTokens(tokenizers.tokenizers.OPENAI, 'Hello')),
        supportedKey: tokenizers.TOKENIZER_SUPPORTED_KEY,
      },
      regexEngine: {
        presetName: regexEngine.getCurrentPresetName(),
        allowedBefore: regexEngine.isPresetScriptsAllowed(),
        allowedAfter: (await regexEngine.allowPresetScripts(regexEngine.getCurrentPresetName())) && regexEngine.isPresetScriptsAllowed(),
        disallowed: (await regexEngine.disallowPresetScripts(regexEngine.getCurrentPresetName())) && !regexEngine.isPresetScriptsAllowed(),
      },
      groups2: {
        avatar: groups.getGroupAvatar(groupId),
        past: (await groups.getGroupPastChats(groupId)).length,
        members: groups.getGroupCharacterCardsLazy(groupId).length,
        depth: groups.getGroupDepthPrompts(groupId),
        memberIndex: groups.findGroupMemberId(groupId, 'RefactorTest.png'),
        automode: groups.is_group_automode_enabled(),
        generationId: groups.group_generation_id,
      },
      wi: await (async () => {
        const names = window.SillyTavern.getContext().getWorldInfoNames();
        const world = await wi.loadWorldInfo(names[0]);
        const uid = Object.keys(world?.entries ?? {})[0];
        const entry = uid === undefined ? null : await wi.getWorldEntry(names[0], uid);
        const fake = { entries: { 1: { uid: 1 } } };
        wi.setWIOriginalDataValue(fake, 1, 'content', 'orig');
        const stored = fake.entries[1].originalData?.content;
        wi.deleteWIOriginalDataValue(fake, 1, 'content');
        return {
          entryContent: entry ? String(entry.content) : null,
          split: wi.splitKeywordsAndRegexes('a, /b/i, c'),
          sorted: (await wi.getSortedEntries()).map(e => `${e.world}#${e.uid}`),
          stSorted: wi.sortWorldInfoEntries([{ order: 1, uid: 1 }, { order: 5, uid: 2 }, { order: 9, uid: 3, disable: true }, { order: 0, uid: 4, constant: true }]).map(e => e.uid),
          keyMap: wi.originalWIDataKeyMap.content,
          stored,
          deleted: !('content' in (fake.entries[1].originalData ?? {})),
        };
      })(),
      secrets: {
        openaiKey: secrets.SECRET_KEYS.OPENAI,
        resolved: String(secrets.resolveSecretKey()).startsWith('api_key_'),
        state: await secrets.readSecretState(),
        ...(await (async () => {
          const events = [];
          const ctx = window.SillyTavern.getContext();
          for (const name of ['SECRET_WRITTEN', 'SECRET_DELETED']) ctx.eventSource.on(ctx.eventTypes[name], key => events.push(`${name}:${key}`));
          const written = await secrets.writeSecret('api_key_test', 'abc', 'T');
          return { written, read: await secrets.findSecret('api_key_test'), deleted: await secrets.deleteSecret('api_key_test'), events };
        })()),
        label: secrets.getSecretLabelById('x'),
      },
    };
  }, group.id);

  // ST's chat routes extensions call directly: a character's chat list and a group chat by its id
  const routes = await page.evaluate(async groupId => {
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
    // a group chat written here, so it exists whatever the steps above did to the group's chats
    const groupChatId = 'RouteProbeChat';
    const groupNow = (await fetch('/api/groups').then(r => r.json())).find(g => g.id === groupId);
    await fetch(`/api/groups/${encodeURIComponent(groupId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...groupNow, chats: [...groupNow.chats, groupChatId] }) });
    await fetch(`/api/groups/${encodeURIComponent(groupId)}/chats/${groupChatId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ header: { user_name: 'U', character_name: 'G', chat_metadata: { probe: 1 } }, messages: [{ name: 'U', is_user: true, mes: 'hi' }] }) });
    return {
      simple: await post('/api/characters/chats', { avatar_url: 'RefactorTest.png', simple: true }),
      full: await post('/api/characters/chats', { avatar_url: 'RefactorTest.png' }),
      group: await post('/api/chats/group/get', { id: groupChatId }),
      unknownGroup: await post('/api/chats/group/get', { id: 'no-such-chat' }),
    };
  }, group.id);
  assert(Array.isArray(routes.simple) && routes.simple.length > 0, 'the character has chats');
  assert(routes.simple.every(c => /\.jsonl$/.test(c.file_name) && c.file_id === c.file_name.replace(/\.jsonl$/, '')), 'simple entries are { file_name, file_id }');
  assert(routes.full.every(c => typeof c.chat_items === 'number' && typeof c.file_size === 'string' && typeof c.last_mes === 'number'), 'full entries carry ST chat info');
  assert(Array.isArray(routes.group) && routes.group.length >= 1 && routes.group[0].chat_metadata, 'a group chat comes back as its JSONL lines: ' + JSON.stringify(routes.group).slice(0, 300));
  assert.deepEqual(routes.unknownGroup, []);

  const implemented = {
    'scripts/utils.js': ['Stopwatch', 'RateLimiter', 'incrementString', 'parseStringArray', 'stringToRange', 'normalizeArray', 'convertValueType', 'convertTextToBase64', 'PAGINATION_TEMPLATE', 'navigation_option', 'getCharIndex', 'findChar', 'findPersona', 'getFreeName', 'getFileBuffer', 'isSameFile', 'isExternalUrl', 'urlContentToDataUri', 'importFromExternalUrl', 'resolveAvatarData', 'formatTime', 'getReadableText', 'setDatasetProperty', 'isElementInViewport', 'toggleDrawer', 'shakeElement', 'sortByCssOrder', 'sortMoments', 'supportedImageMimeTypes', 'calculateThumbnailSize', 'createThumbnail', 'convertImageFile', 'ensureImageFormatSupported', 'hasAnimation', 'addLongPressEvent', 'createTimeout', 'logSlashCommandWarn', 'getSelect2OptionId', 'isSelect2ChoiceElement', 'select2ChoiceClickSubscribe', 'select2ModifyOptions', 'dynamicSelect2DataViaAjax', 'localizePagination', 'setupScrollToTop', 'saveCaretPosition', 'restoreCaretPosition', 'runAfterAnimation', 'getImageSizeFromDataURL'],
    'script.js': ['settings', 'settingsReady', 'getSettings', 'getStoppingStrings', 'getMaxContextTokens', 'getMaxResponseTokens', 'getGeneratingApi', 'getGeneratingModel', 'getGenerateUrl', 'getCurrentChatDetails', 'setUserName', 'parseMesExamples', 'baseChatReplace', 'mesForShowdownParse', 'active_character', 'active_group', 'getSystemMessageByType', 'setCharacterId', 'setCharacterName', 'setActiveCharacter', 'setActiveGroup', 'select_selected_character', 'setUserAvatar', 'getNextMessageId', 'isMessageSwipeable', 'updateMessageElement', 'pingServer', 'duplicateCharacter', 'renameCharacter'],
    'scripts/variables.js': ['addLocalVariable', 'addGlobalVariable', 'incrementLocalVariable', 'decrementGlobalVariable', 'deleteLocalVariable', 'existsLocalVariable', 'evalBoolean', 'resolveVariable'],
    'scripts/group-chats.js': ['getGroups', 'getGroupNames', 'getGroupChat', 'getGroupChatNames', 'deleteGroupChat', 'deleteGroupChatByName', 'openGroupById', 'getGroupAvatar', 'getGroupPastChats', 'getGroupCharacterCards', 'getGroupCharacterCardsLazy', 'getGroupDepthPrompts', 'groupCandidatesFilter', 'groupMembersFilter', 'findGroupMemberId', 'resetSelectedGroup', 'openGroupId', 'createNewGroupChat', 'deleteGroup', 'editGroup', 'renameGroupChat', 'saveGroupChat', 'saveGroupBookmarkChat', 'importGroupChat', 'regenerateGroup', 'renameGroupMember', 'group_generation_id', 'is_group_automode_enabled'],
    'scripts/world-info.js': ['getWorldEntry', 'getSortedEntries', 'sortWorldInfoEntries', 'splitKeywordsAndRegexes', 'originalWIDataKeyMap', 'setWIOriginalDataValue', 'deleteWIOriginalDataValue', 'initWorldInfo', 'updateWorldInfoSettings', 'worldInfoFilter', 'setWorldInfoButtonClass', 'checkEmbeddedWorld', 'importEmbeddedWorldInfo'],
    'scripts/secrets.js': ['SECRET_KEYS', 'secret_state', 'initSecrets', 'resolveSecretKey', 'getSecretLabelById', 'canViewSecrets', 'readSecretState', 'findSecret', 'writeSecret', 'deleteSecret', 'renameSecret', 'rotateSecret', 'checkOpenRouterAuth'],
    'scripts/tags.js': ['TAG_FOLDER_TYPES', 'TAG_FOLDER_DEFAULT_TYPE', 'tag_filter_type', 'tag_sort_mode', 'tag_import_setting', 'getTagKeyForEntity', 'getTagsList', 'addTagsToEntity', 'removeTagFromEntity', 'renameTagKey', 'searchCharByName', 'compareTagsForSort', 'sortTags', 'appendTagToList', 'createTagMapFromList', 'isBogusFolder'],
    'scripts/personas.js': ['persona_description_positions', 'getUserAvatars', 'buildPersonaAvatarList', 'getConnectedPersonas', 'setUserAvatar', 'setPersonaDescription', 'isPersonaLocked', 'personasFilter'],
    'scripts/slash-commands.js': ['UNIQUE_APIS', 'commandsFromChatInputAbortController', 'isExecutingCommandsFromChatInput', 'pauseScriptExecution', 'stopScriptExecution', 'validateArrayArg', 'validateArrayArgString', 'generateSystemMessage', 'getNameAndAvatarForMessage', 'sendMessageAs', 'sendNarratorMessage', 'executeSlashCommandsOnChatInput', 'processChatSlashCommands', 'getSlashCommandsHelp', 'initDefaultSlashCommands', 'initSlashCommandAutoComplete', 'setSlashCommandAutoComplete', 'activateScriptButtons', 'deactivateScriptButtons'],
    'scripts/chats.js': ['getCurrentEntityId', 'isExternalMediaAllowed', 'formatCreatorNotes', 'encodeStyleTags', 'decodeStyleTags', 'appendFileContent', 'getDataBankAttachments', 'hasPendingFileAttachment', 'hideChatMessage', 'unhideChatMessage', 'hideChatMessageRange', 'initChatUtilities', 'addDOMPurifyHooks', 'preserveNeutralChat', 'restoreNeutralChat'],
    'scripts/power-user.js': ['context_presets', 'chat_styles', 'getContextSettings', 'getCustomStoppingStrings', 'addEphemeralStoppingString', 'flushEphemeralStoppingStrings', 'performFuzzySearch', 'fuzzySearchCharacters', 'fuzzySearchGroups', 'fuzzySearchPersonas', 'fuzzySearchTags', 'fuzzySearchWorldInfo', 'sortEntitiesList', 'playMessageSound', 'getThemeObject'],
    'scripts/openai.js': ['MINIMAX_ENDPOINT', 'SILICONFLOW_ENDPOINT', 'POLLINATIONS_ENDPOINT', 'ZAI_ENDPOINT', 'reasoning_effort_types', 'verbosity_levels', 'tool_reasoning_modes', 'model_list', 'proxies', 'selected_proxy', 'openai_settings', 'getChatCompletionPreset', 'getPresetApplicationPromise', 'getPromptPosition', 'getPromptRole', 'formatWorldInfo', 'parseExampleIntoIndividual', 'prepareOpenAIMessages', 'isImageInliningSupported', 'isReasoningSignatureSupported', 'tryParseStreamingError', 'sendOpenAIRequest', 'getStreamingReply', 'Message', 'MessageCollection', 'ChatCompletion', 'TokenHandler', 'IdentifierNotFoundError'],
    'scripts/tokenizers.js': ['BYTES_PER_TOKEN', 'CHARACTERS_PER_TOKEN_RATIO', 'TEXTGEN_TOKENIZERS', 'ENCODE_TOKENIZERS', 'TOKENIZER_SUPPORTED_KEY', 'TOKENIZER_WARNING_KEY', 'decodeTextTokens', 'getAvailableTokenizers', 'getFriendlyTokenizerName', 'getTokenizerBestMatch', 'selectTokenizer', 'saveTokenCache', 'initTokenizers'],
    'scripts/extensions/regex/engine.js': ['SCRIPT_TYPE_UNKNOWN', 'RegexProvider', 'getRegexScripts', 'getScriptsByType', 'getCurrentPresetName', 'getCurrentPresetAPI', 'isPresetScriptsAllowed', 'isScopedScriptsAllowed', 'allowPresetScripts', 'disallowPresetScripts', 'allowScopedScripts', 'disallowScopedScripts'],
  };
  for (const [module, names] of Object.entries(implemented)) {
    const missing = result.missing[module] ?? [];
    const stillMissing = names.filter(n => missing.includes(n));
    assert.deepEqual(stillMissing, [], `${module} still stubs: ${stillMissing.join(', ')}`);
  }
  const u = result.utils;
  assert.equal(u.incrementString, 'file10');
  assert.deepEqual(u.parseJson, ['x', 'y']);
  assert.deepEqual(u.parseCsv, ['a', 'b']);
  assert.deepEqual(u.range, [2, 5]);
  assert.deepEqual(u.normalize, ['a', 'b']);
  assert.equal(u.number, 5);
  assert.equal(u.base64, 'aGk=');
  assert.equal(u.stopwatch, true);
  assert.equal(u.ticks, 1, 'ST Stopwatch: tick runs the action only after its interval');
  assert.ok(u.limiterWaited >= 140, 'ST RateLimiter: rapid waitForResolve calls are held back by the interval');
  assert(u.charIndex >= 0);
  assert.equal(u.foundChar, 'RefactorTest.png');
  assert.equal(u.foundPersona, 'ModPersona');
  assert.equal(u.freeName, 'X (1)');
  assert.equal(u.sameFile, true);
  assert.deepEqual(u.external, [true, false]);
  assert.equal(u.mimes, true);
  assert.deepEqual(u.thumb, { thumbnailWidth: 100, thumbnailHeight: 50 });
  assert.equal(u.optionId, 'a-b');
  assert.equal(u.readable, 'x');
  assert.equal(u.dataset, '3');
  assert.equal(typeof u.inViewport, 'boolean');
  assert(result.script.context > 0, 'context tokens come from the session');
  assert.equal(result.script.settings, true);
  assert.equal(result.script.stopping, true);
  assert.equal(result.script.replaced, 'C/U');
  assert.equal(typeof result.script.details.chatId, 'string');
  assert.equal(typeof result.script.details.characterId, 'number');
  assert.deepEqual(result.vars, { n: 3, num: 42, g: 3, exists: true, afterDelete: false, inv: ['a', 'b', 'sword', 'shield'], obj: { k: 'x' }, log: 'abc' });
  assert(result.groups.names.includes('ModGroup'));
  assert(result.groups.list >= 1);
  assert.deepEqual(result.groups.chat, []);
  assert.deepEqual(result.tags, {
    added: true, list: ['Fav'], removed: true, after: [],
    key: 'RefactorTest.png', search: 'RefactorTest.png', sorted: ['a', 'b'], folder: ['NONE', true, 2],
  });
  assert.equal(result.personas.positions, 0);
  assert(result.personas.avatars.length >= 1);
  assert.equal(result.personas.hasNew, true);
  assert.equal(result.slash.system.is_system, true);
  assert.deepEqual(result.slash.array, ['a', 'b']);
  assert.deepEqual(result.slash.named, { name: 'X', avatar: 'x.png' });
  assert.equal(typeof result.slash.narratorId, 'number');
  assert.equal(result.chats.entity, 'RefactorTest.png');
  assert(result.chats.notes.includes('one<br>two'));
  assert.deepEqual(result.chats.attachments, []);
  assert.equal(result.chats.hidden, true);
  assert.equal(result.chats.hiddenAfter, true);
  assert.equal(result.chats.shown, true);
  assert.equal(result.chats.shownAfter, false);
  assert.equal(result.power.presets, true);
  assert.equal(result.power.styles, true);
  assert.equal(result.power.collapsed, 'a\nb');
  assert(result.power.characters.includes('RefactorTest'));
  assert(result.power.worlds.length >= 0);
  assert(Array.isArray(result.power.stopping));
  assert.equal(result.power.ephemeral, true);
  assert.equal(result.openai.endpoint, 'global');
  assert.equal(result.openai.effort, 'low');
  assert.equal(result.openai.preset, true);
  assert.equal(result.openai.position, 0);
  assert.equal(result.openai.role, 'system');
  assert.equal(result.openai.signature, false);
  assert.deepEqual(result.openai.parsed, { message: 'boom' });
  assert.deepEqual(result.openai.message, { role: 'user', content: 'x' });
  assert.equal(result.scriptState.chid, 0);
  assert.equal(result.scriptState.renamed, 'RenamedChar');
  assert.equal(result.scriptState.groupAfter, 'g1');
  assert.equal(typeof result.scriptState.nextId, 'number');
  assert.equal(result.scriptState.ping, true);
  assert.equal(result.scriptState.updated, true);
  assert.equal(result.tokenizers.available, true);
  assert.equal(result.tokenizers.roundtrip, 'Hello');
  assert.equal(result.tokenizers.supportedKey, 'tokenizer_supported');
  assert.equal(result.regexEngine.presetName, 'Default');
  assert.equal(result.regexEngine.allowedBefore, false);
  assert.equal(result.regexEngine.allowedAfter, true);
  assert.equal(result.regexEngine.disallowed, true);
  assert(result.groups2.avatar.includes('RefactorTest'));
  assert.equal(result.groups2.memberIndex, 0);
  assert.equal(result.groups2.automode, false);
  assert.equal(result.groups2.generationId, null);
  assert.equal(result.groups2.members, 1);
  assert.deepEqual(result.wi.split, ['a', '/b/i', 'c']);
  // ST getSortedEntries(): every entry of the lorebooks in play (the card's TestWorld), in scan order
  assert.deepEqual(result.wi.sorted.sort(), ['TestWorld#0', 'TestWorld#1']);
  assert.deepEqual(result.wi.stSorted, [4, 2, 1, 3], 'sortWorldInfoEntries returns the array by the default priority sort of ST');
  assert.equal(result.wi.keyMap, 'content');
  assert.equal(result.wi.stored, 'orig');
  assert.equal(result.wi.deleted, true);
  assert(result.wi.entryContent === null || typeof result.wi.entryContent === 'string');
  assert.equal(result.secrets.openaiKey, 'api_key_openai');
  assert.equal(result.secrets.resolved, true);
  // ST's return values: readSecretState and deleteSecret resolve to nothing; findSecret is null while
  // allowKeysExposure is off; getSecretLabelById is '' for an unknown id
  assert.equal(result.secrets.state, undefined);
  assert.equal(typeof result.secrets.written, 'string');
  assert.equal(result.secrets.read, null);
  assert.equal(result.secrets.deleted, undefined);
  assert.deepEqual(result.secrets.events, ['SECRET_WRITTEN:api_key_test', 'SECRET_DELETED:api_key_test'], 'secret changes announce themselves as in ST');
  assert.equal(result.secrets.label, '');
  const persona = await page.evaluate(() => window.SillyTavern.getContext().name1);
  assert.deepEqual([result.littleWhiteBox.joined, result.littleWhiteBox.plain, result.littleWhiteBox.none], [`\nfirst\nsecond ${persona}\n`, `first | second ${persona}`, ''], 'getExtensionPrompt joins by name, wraps and substitutes');
  assert.equal(result.littleWhiteBox.maxDepth, 10000);
  assert.deepEqual(result.littleWhiteBox.reload, ['function', false]);
  assert.deepEqual(result.littleWhiteBox.mutex, [true, true, false], 'SimpleMutex drops an update asked for during another');
  assert.deepEqual(result.littleWhiteBox.substitute, { NONE: 0, RAW: 1, ESCAPED: 2 });
  assert.deepEqual(errors, []);
  console.log('ST module shims: added utils/script/vars/group exports behave like ST.');
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
