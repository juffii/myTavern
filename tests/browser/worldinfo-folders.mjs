/**
 * The world info explorer: every book in the tree, folders from mytavern.folder, the virtually
 * scrolled details list, selecting and dragging (into folders, between entries, to another book),
 * rename, cut and paste, the context menu and opening an entry.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-wi-folders');
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');

  // FolderWorld: folders A (10), B (5) and B/C (5), then 280 entries at the top level; Other: one entry
  const entries = {};
  const add = (uid, folder) => (entries[uid] = { uid, comment: `E${uid}`, content: `c${uid}`, key: [`k${uid}`], displayIndex: uid, ...(folder ? { mytavern: { folder } } : {}) });
  for (let i = 0; i < 10; i++) add(i, 'A');
  for (let i = 10; i < 15; i++) add(i, 'B');
  for (let i = 15; i < 20; i++) add(i, 'B/C');
  for (let i = 20; i < 300; i++) add(i, '');
  const put = (name, book) => fetch(`${url}/api/worlds/${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(book) });
  await put('FolderWorld', { entries });
  await put('Other', { entries: { 0: { uid: 0, comment: 'O0', content: 'o', key: [], displayIndex: 0 } } });
  const saved = name => fetch(`${url}/api/worlds/${encodeURIComponent(name)}`).then(r => r.json());
  const until = async (name, test, label) => {
    for (let i = 0; i < 150; i++) {
      const book = await saved(name);
      if (test(book)) return book;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.fail(`not saved: ${label}`);
  };
  const folderOf = e => e?.mytavern?.folder ?? '';
  const inFolder = (book, folder) => Object.values(book.entries).filter(e => folderOf(e) === folder).map(e => e.comment).sort();

  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const shot = name => page.locator('.mt-wi-explorer').screenshot({ path: `data/browser-wi-folders/${name}.png` });
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext().worldNames?.includes('FolderWorld'));
    await page.locator('#WIDrawerIcon').click();
    const row = key => page.locator(`.mt-wi-item[data-key="${key}"]`);
    const names = () => page.locator('.mt-wi-item .mt-wi-name-text').allTextContents();
    const crumbs = () => page.locator('.mt-wi-crumb').allTextContents();

    // the top level lists the books; the tree has them all
    await row('bFolderWorld').waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(await page.locator('.mt-wi-tree-row .mt-wi-tree-label').allTextContents(), ['World Info', 'FolderWorld', 'Other', 'TestWorld']);
    await shot('books');
    await row('bFolderWorld').dblclick();
    await row('fA').waitFor();
    assert.deepEqual(await crumbs(), ['World Info', 'FolderWorld']);
    assert.deepEqual((await names()).slice(0, 4), ['A', 'B', 'E20', 'E21'], 'the list order: folders where their first entry is');
    const rendered = await page.locator('.mt-wi-item[data-key^="e"]').count();
    assert(rendered > 5 && rendered < 120, `rendered ${rendered} of 280 entries`);
    assert.deepEqual(await page.locator('.mt-wi-tree-row .mt-wi-tree-label').allTextContents(), ['World Info', 'FolderWorld', 'A', 'B', 'Other', 'TestWorld']);
    await shot('book');
    // the server says which books have folders (no book downloads for the tree): one without has nothing to expand
    await page.waitForFunction(() => !document.querySelector('.mt-wi-tree-row[title="Other"] .mt-wi-tree-chevron.closed'));
    assert.equal(await page.locator('.mt-wi-tree-row[title="Other"] .mt-wi-tree-chevron:is(.open, .closed)').count(), 0);
    // a column sorts up, down, then not at all (the book's own order)
    const nameHead = page.locator('.mt-wi-head .mt-wi-c-name');
    await nameHead.click();
    assert.deepEqual((await names()).slice(0, 3), ['A', 'B', 'E100']);
    await nameHead.click();
    assert.deepEqual((await names()).slice(0, 3), ['B', 'A', 'E99']);
    await nameHead.click();
    assert.deepEqual((await names()).slice(0, 3), ['A', 'B', 'E20']);

    // select two entries and drag them into B
    await row('e20').click();
    await row('e21').click({ modifiers: ['Control'] });
    assert.equal(await page.locator('.mt-wi-item.selected').count(), 2);
    await row('e20').dragTo(row('fB'));
    let book = await until('FolderWorld', b => folderOf(b.entries['20']) === 'B' && folderOf(b.entries['21']) === 'B', 'E20, E21 into B');
    // open B: in the book's own order its subfolder sits where its first entry is
    await row('fB').dblclick();
    await page.waitForFunction(() => document.querySelector('.mt-wi-crumb.current')?.textContent === 'B');
    assert.deepEqual(await names(), ['E10', 'E11', 'E12', 'E13', 'E14', 'C', 'E20', 'E21']);
    await page.locator('.mt-wi-nav[aria-label="Back"]').click();
    await row('fA').waitFor();

    // F2 renames; cut and paste moves
    await row('fA').click();
    await page.keyboard.press('F2');
    await page.locator('dialog[open] .popup-input').fill('Alpha');
    await page.locator('dialog[open] .popup-button-ok').click();
    book = await until('FolderWorld', b => inFolder(b, 'Alpha').length === 10, 'A renamed');
    await row('e22').click();
    await page.keyboard.press('Control+x');
    await row('fAlpha').dblclick();
    await row('e0').waitFor();
    await page.locator('.mt-wi-list').focus();
    await page.keyboard.press('Control+v');
    book = await until('FolderWorld', b => folderOf(b.entries['22']) === 'Alpha', 'E22 pasted into Alpha');

    // in the book's own order (no column sorted), drag an entry in front of another
    await row('e22').waitFor();
    await row('e22').dragTo(row('e0'), { targetPosition: { x: 200, y: 4 } });
    book = await until('FolderWorld', b => b.entries['22'].displayIndex < b.entries['0'].displayIndex, 'E22 before E0');
    assert.deepEqual((await names()).slice(0, 2), ['E22', 'E0']);

    // the context menu
    await row('e1').click({ button: 'right' });
    const menu = page.locator('.mt-wi-menu');
    await menu.waitFor();
    for (const item of ['Open', 'Cut', 'Copy', 'Rename', 'Delete']) assert(await menu.getByText(item, { exact: true }).isVisible(), item);
    await shot('menu');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });

    // drag an entry onto a folder in the tree, and onto another book
    await page.locator('.mt-wi-tree-row', { hasText: 'B' }).locator('.mt-wi-tree-chevron').click();
    await page.locator('.mt-wi-tree-row[title="B/C"]').waitFor();
    await row('e1').dragTo(page.locator('.mt-wi-tree-row[title="B/C"]'));
    book = await until('FolderWorld', b => folderOf(b.entries['1']) === 'B/C', 'E1 into B/C from the tree');
    await row('e2').dragTo(page.locator('.mt-wi-tree-row[title="Other"]'));
    const other = await until('Other', b => Object.values(b.entries).some(e => e.comment === 'E2'), 'E2 into Other');
    assert.equal(Object.keys(other.entries).length, 2);
    book = await until('FolderWorld', b => !Object.values(b.entries).some(e => e.comment === 'E2'), 'E2 left FolderWorld');

    // open an entry: its settings replace the list
    await row('e3').dblclick();
    const page3 = page.locator('.world_entry[data-uid="3"]');
    await page3.waitFor();
    assert.deepEqual(await crumbs(), ['World Info', 'FolderWorld', 'Alpha', 'E3']);
    assert.equal(await page3.locator('input[name="comment"]').inputValue(), 'E3');
    await page3.getByLabel('Order', { exact: true }).fill('42');
    book = await until('FolderWorld', b => b.entries['3'].order === 42, 'order edited');
    await shot('entry');
    await page.locator('.mt-wi-nav[aria-label="Back"]').click();
    await row('e3').waitFor();
    assert.equal(await page.locator('.mt-wi-item.selected').getAttribute('data-key'), 'e3', 'coming back selects the entry');

    // import files: a picture becomes an image entry, a text file an entry of its type
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    await page.locator('#mt_wi_import').click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.mt-wi-menu').getByText('Files into this folder…').click()]);
    await chooser.setFiles([{ name: '地图.png', mimeType: 'image/png', buffer: pngBytes }, { name: '规则.md', mimeType: 'text/markdown', buffer: Buffer.from('# 规则') }]);
    book = await until('FolderWorld', b => ['地图.png', '规则.md'].every(n => Object.values(b.entries).some(e => e.comment === n)), 'files imported');
    const map = Object.values(book.entries).find(e => e.comment === '地图.png');
    assert(map.mytavern.image.startsWith('data:image/png;base64,') && folderOf(map) === 'Alpha', 'the picture is in mytavern.image, in the open folder');
    assert.equal(Object.values(book.entries).find(e => e.comment === '规则.md').content, '# 规则');
    await row(`e${map.uid}`).dblclick();
    await page.locator('.mt-wi-image img').waitFor();
    await page.waitForFunction(() => document.querySelector('.mt-wi-image-info span')?.textContent.startsWith('1 × 1'));
    assert.equal(await page.locator('.mt-wi-page').getByLabel('Position', { exact: true }).count(), 0, 'a picture goes with a user message: no position');
    await shot('image');
    await page.locator('.mt-wi-nav[aria-label="Back"]').click();

    // New ▾ makes typed entries, named for their type, and opens them
    await page.locator('#mt_wi_new').click();
    await page.locator('.mt-wi-menu').waitFor();
    await page.screenshot({ path: 'data/browser-wi-folders/new-menu.png', clip: { x: 0, y: 0, width: 1400, height: 700 } });
    await page.locator('.mt-wi-menu').getByText('Markdown entry', { exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.mt-wi-page input[name="comment"]')?.value === 'New entry.md');
    await page.locator('.mt-wi-nav[aria-label="Back"]').click();

    // search the book from its top
    await page.locator('.mt-wi-crumb', { hasText: 'FolderWorld' }).click();
    await page.locator('#world_info_search').fill('E1');
    await page.waitForFunction(() => document.querySelectorAll('.mt-wi-item').length > 5);
    assert((await names()).every(n => n.includes('1')), 'search results match');
    await shot('search');

    // phone width: fewer columns; the tree opens from the address bar
    await page.locator('#world_info_search').fill('');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.mt-wi-tree').isVisible(), false);
    assert(await page.locator('.mt-wi-explorer').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'the explorer overflows at 390px');
    await shot('mobile');
    await page.locator('.mt-wi-tree-button').click();
    assert(await page.locator('.mt-wi-tree').isVisible());
    await shot('mobile-tree');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ rendered, errors }));
  } catch (error) {
    console.log('Page errors:', errors);
    await page.screenshot({ path: 'data/browser-wi-folders/failure.png', fullPage: false });
    throw error;
  }
} finally {
  if (browser) await browser.close();
  child.kill();
}
