import { describe, expect, it } from 'vitest';
import { accessOfRequest, addGrant, CHAT_MESSAGES, deniedMessage, describeAccess, FULL_ACCESS, isGranted, SHELL, unaskedMessage, type Grant } from '../src/core/agent/permissions';

const book = { kind: 'world', name: 'Dragons' } as const;

describe('app permissions', () => {
  it('lets changing a book, preset or card include reading it, and nothing else include anything', () => {
    const grants: Grant[] = [{ ...book, access: 'write' }, { ...CHAT_MESSAGES, access: 'write' }, { kind: 'command', name: 'setvar', access: 'run' }];
    expect(isGranted(grants, book, 'read')).toBe(true);
    expect(isGranted(grants, book, 'write')).toBe(true);
    expect(isGranted(grants, { kind: 'world', name: 'Other' }, 'read')).toBe(false);
    expect(isGranted(grants, { kind: 'preset', name: 'Dragons' }, 'read')).toBe(false);
    // changing messages is not deleting them
    expect(isGranted(grants, CHAT_MESSAGES, 'delete')).toBe(false);
    expect(isGranted(grants, { kind: 'command', name: 'setvar' }, 'run')).toBe(true);
    expect(isGranted(grants, { kind: 'command', name: 'del' }, 'run')).toBe(false);
    expect(isGranted(undefined, book, 'read')).toBe(false);
  });

  it('adds a grant once, a wider one replacing the narrower', () => {
    const read = addGrant([], book, 'read');
    expect(read).toEqual([{ ...book, access: 'read' }]);
    expect(addGrant(read, book, 'read')).toBe(read);
    const write = addGrant(read, book, 'write');
    expect(write).toEqual([{ ...book, access: 'write' }]);
    expect(addGrant(write, book, 'read')).toBe(write);
    // both kept: neither includes the other
    expect(addGrant(addGrant([], CHAT_MESSAGES, 'write'), CHAT_MESSAGES, 'delete')).toHaveLength(2);
  });

  it('covers every one of a kind with name *, a folder and what is under it, and everything with full access', () => {
    const all = addGrant([{ ...book, access: 'read' }, { kind: 'world', name: 'Other', access: 'write' }], { kind: 'world', name: '*' }, 'write');
    // the narrower grants go
    expect(all).toEqual([{ kind: 'world', name: '*', access: 'write' }]);
    expect(isGranted(all, { kind: 'world', name: 'Anything' }, 'read')).toBe(true);
    expect(isGranted(all, { kind: 'preset', name: 'Anything' }, 'read')).toBe(false);
    expect(addGrant(all, book, 'write')).toBe(all);
    const folder: Grant[] = [{ kind: 'files', name: 'D:/games', access: 'write' }];
    expect(isGranted(folder, { kind: 'files', name: 'd:/games/snake' }, 'read')).toBe(true);
    expect(isGranted(folder, { kind: 'files', name: 'D:/gamesx' }, 'read')).toBe(false);
    expect(addGrant(folder, { kind: 'files', name: 'D:/games/snake' }, 'read')).toBe(folder);
    expect(isGranted([FULL_ACCESS], SHELL, 'run')).toBe(true);
    expect(isGranted([FULL_ACCESS], CHAT_MESSAGES, 'delete')).toBe(true);
  });

  it('tells the model what was denied and what the user said', () => {
    expect(deniedMessage(book, 'write', ' Use the other book ')).toBe('The user did not allow this tool to change the lorebook "Dragons". The user said: Use the other book');
    expect(deniedMessage({ kind: 'character', name: '' }, 'write')).toBe('The user did not allow this tool to create a character card.');
    expect(deniedMessage({ kind: 'command', name: 'del' }, 'run')).toContain('run the slash command /del');
    expect(deniedMessage(CHAT_MESSAGES, 'delete')).toContain('delete messages of this chat');
    expect(unaskedMessage({ kind: 'preset', name: 'P' }, 'read')).toContain('cannot be asked');
  });

  it('finds the book, preset or card a request to the server reads or writes', () => {
    expect(accessOfRequest('GET', '/api/worlds/Dragons%20Lore')).toEqual({ target: { kind: 'world', name: 'Dragons Lore' }, access: 'read' });
    expect(accessOfRequest('PUT', '/api/worlds/Dragons')).toEqual({ target: book, access: 'write' });
    expect(accessOfRequest('POST', '/api/worlds/Dragons/rename')).toEqual({ target: book, access: 'write' });
    expect(accessOfRequest('DELETE', '/api/presets/P')).toEqual({ target: { kind: 'preset', name: 'P' }, access: 'write' });
    expect(accessOfRequest('get', '/api/characters/A.png?x=1')).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'read' });
    expect(accessOfRequest('GET', '/api/characters/A.png/export')?.access).toBe('read');
    expect(accessOfRequest('PUT', '/api/characters/A.png/image')?.access).toBe('write');
    // a card file imported over an existing card
    expect(accessOfRequest('POST', '/api/characters/A.png/import')).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'write' });
    // new cards have no name yet
    for (const path of ['/api/characters', '/api/characters/import', '/api/characters/create', '/api/characters/A.png/duplicate']) {
      expect(accessOfRequest('POST', path)).toEqual({ target: { kind: 'character', name: '' }, access: 'write' });
    }
    // SillyTavern's endpoints name it in the body
    expect(accessOfRequest('POST', '/api/worldinfo/get', '{"name":"Dragons"}')).toEqual({ target: book, access: 'read' });
    expect(accessOfRequest('POST', '/api/worldinfo/edit', '{"name":"Dragons","data":{}}')).toEqual({ target: book, access: 'write' });
    expect(accessOfRequest('POST', '/api/characters/get', '{"avatar_url":"A.png"}')).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'read' });
    expect(accessOfRequest('POST', '/api/characters/edit', '{"avatar_url":"A.png","ch_name":"A"}')).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'write' });
    for (const route of ['edit-avatar', 'edit-attribute', 'rename', 'delete']) {
      expect(accessOfRequest('POST', `/api/characters/${route}`, '{"avatar_url":"A.png"}'), route).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'write' });
    }
    expect(accessOfRequest('POST', '/api/characters/export', '{"avatar_url":"A.png","format":"png"}')).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'read' });
    expect(accessOfRequest('POST', '/api/characters/duplicate', '{"avatar_url":"A.png"}')).toEqual({ target: { kind: 'character', name: '' }, access: 'write' });
    // ST's merge: one card, the one card listed, or every card
    expect(accessOfRequest('POST', '/api/characters/merge-attributes', '{"avatar":"A.png","data":{}}')).toEqual({ target: { kind: 'character', name: 'A.png' }, access: 'write' });
    expect(accessOfRequest('POST', '/api/characters/merge-attributes', '{"avatars":["B.png"],"data":{}}')).toEqual({ target: { kind: 'character', name: 'B.png' }, access: 'write' });
    expect(accessOfRequest('POST', '/api/characters/merge-attributes', '{"avatars":[],"data":{}}')).toEqual({ target: { kind: 'character', name: '*' }, access: 'write' });
    expect(describeAccess({ kind: 'character', name: '*' }, 'write')).toBe('change every character card');
    expect(accessOfRequest('POST', '/api/presets/save', '{"apiId":"openai","name":"P","preset":{}}')).toEqual({ target: { kind: 'preset', name: 'P' }, access: 'write' });
    expect(accessOfRequest('POST', '/api/presets/delete', '{"apiId":"openai","name":"P"}')).toEqual({ target: { kind: 'preset', name: 'P' }, access: 'write' });
    // ST's templates are not presets of the app; an asset download reads a site
    expect(accessOfRequest('POST', '/api/presets/save', '{"apiId":"instruct","name":"P","preset":{}}')).toBeUndefined();
    expect(accessOfRequest('POST', '/api/assets/download', '{"url":"https://files.catbox.moe/a.mp3","category":"bgm","filename":"a.mp3"}')).toEqual({ target: { kind: 'web', name: 'files.catbox.moe' }, access: 'read' });
    expect(accessOfRequest('POST', '/api/worldinfo/delete', '{"name":"Dragons"}')).toEqual({ target: book, access: 'write' });
    expect(accessOfRequest('POST', '/api/worldinfo/import', '{}')).toEqual({ target: { kind: 'world', name: '' }, access: 'write' });
    // myTavern's own preset and card routes of the same names keep naming the preset or card in the path
    expect(accessOfRequest('PUT', '/api/presets/save')).toEqual({ target: { kind: 'preset', name: 'save' }, access: 'write' });
    // lists of names, pictures, chats and other paths are not asked about
    for (const [method, path] of [['GET', '/api/worlds'], ['POST', '/api/characters/all'], ['POST', '/api/characters/batch'], ['POST', '/api/characters/chats'], ['POST', '/api/presets/restore'], ['POST', '/api/worldinfo/list'], ['GET', '/api/characters/A.png/image'], ['GET', '/api/characters/A.png/chats'], ['GET', '/api/settings'], ['GET', '/characters/A.png'], ['GET', '/api/worlds/%E0%A4%A']]) {
      expect(accessOfRequest(method, path)).toBeUndefined();
    }
  });

  it('asks before commands on this computer; one grant covers every command', () => {
    expect(accessOfRequest('POST', '/api/shell')).toEqual({ target: SHELL, access: 'run' });
    expect(isGranted([{ ...SHELL, access: 'run' }], SHELL, 'run')).toBe(true);
    expect(describeAccess(SHELL, 'run')).toBe('run commands on this computer');
  });

  it('asks before a SillyTavern server plugin route like before the shell, one grant per plugin', () => {
    const plugin = { kind: 'plugin' as const, name: 'demo' };
    expect(accessOfRequest('POST', '/api/plugins/demo/echo')).toEqual({ target: plugin, access: 'run' });
    expect(accessOfRequest('GET', '/api/plugins/demo')).toEqual({ target: plugin, access: 'run' });
    expect(accessOfRequest('GET', '/api/server-plugins')).toBeUndefined();
    expect(isGranted([{ ...plugin, access: 'run' }], { kind: 'plugin', name: 'other' }, 'run')).toBe(false);
    expect(describeAccess(plugin, 'run')).toBe('call the server plugin "demo"');
  });
});
