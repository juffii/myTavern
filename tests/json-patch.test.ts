import { describe, expect, it } from 'vitest';
import { applyPatch, diff, diffList, PatchError, type PatchOp } from '../src/core/json-patch';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const texts = (list: unknown[]) => list.map(x => JSON.stringify(x));

describe('JSON Patch', () => {
  it('turns one document into the other, whatever changed', () => {
    // documents shaped like a chat, changed at random many times over
    let seed = 42;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const message = (i: number) => ({ name: i % 2 ? 'A' : 'B', is_user: i % 2 === 0, mes: `text ${i} ${rand(1000)}`, swipes: [`s${rand(9)}`, `s${rand(9)}`], extra: { n: rand(5), 'a/b~c': rand(3) } });
    let doc: any = { header: { chat_metadata: { variables: { hp: 1 } } }, messages: Array.from({ length: 12 }, (_, i) => message(i)) };
    for (let round = 0; round < 300; round++) {
      const next = clone(doc);
      const list = next.messages;
      switch (rand(8)) {
        case 0: list.push(message(100 + round)); break;
        case 1: if (list.length) list.splice(rand(list.length), 1); break;
        case 2: list.splice(rand(list.length + 1), 0, message(200 + round), message(300 + round)); break;
        case 3: if (list.length) list[rand(list.length)].mes += ' more'; break;
        case 4: if (list.length) list[rand(list.length)].swipes.push('new'); break;
        case 5: if (list.length) delete list[rand(list.length)].extra.n; break;
        case 6: next.header.chat_metadata.variables[`k${rand(4)}`] = rand(2) ? { deep: [rand(3)] } : null; break;
        default: if (list.length > 3) list.splice(rand(list.length - 2), 2, message(400 + round)); break;
      }
      const ops = [...diff(doc.header, next.header, '/header'), ...diffList(texts(doc.messages), texts(next.messages), '/messages')];
      expect(applyPatch(clone(doc), clone(ops))).toEqual(next);
      doc = next;
    }
  });

  it('sends an appended message as one small operation', () => {
    const from = Array.from({ length: 200 }, (_, i) => ({ mes: 'x'.repeat(500), i }));
    const to = [...from, { mes: 'new', i: 200 }];
    const ops = diffList(texts(from), texts(to), '/messages');
    expect(ops).toEqual([{ op: 'add', path: '/messages/200', value: { mes: 'new', i: 200 } }]);
  });

  it('sends only the changed field of a changed message', () => {
    const from = [{ mes: 'a', extra: { big: 'x'.repeat(1000), n: 1 } }, { mes: 'b' }];
    const to = [{ mes: 'a', extra: { big: 'x'.repeat(1000), n: 2 } }, { mes: 'b' }];
    expect(diffList(texts(from), texts(to), '/messages')).toEqual([{ op: 'replace', path: '/messages/0/extra/n', value: 2 }]);
  });

  it('gives nothing for equal documents', () => {
    expect(diff({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
  });

  it('refuses operations that do not fit the document', () => {
    const bad: PatchOp[][] = [
      [{ op: 'remove', path: '/missing' }],
      [{ op: 'replace', path: '/list/5', value: 1 }],
      [{ op: 'add', path: '/list/9', value: 1 }],
      [{ op: 'add', path: '/a/b/c', value: 1 }],
      [{ op: 'add', path: '/__proto__', value: {} }],
      [{ op: 'move', path: '/list/0' } as unknown as PatchOp],
      [{ op: 'add', path: 'list', value: 1 }],
    ];
    for (const ops of bad) expect(() => applyPatch({ list: [1, 2], a: 1 }, ops)).toThrow(PatchError);
  });
});
