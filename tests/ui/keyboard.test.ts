import { test, describe, before, beforeEach, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { startApp, type App } from './app.ts';

/** Everything here is done without touching the mouse. */

let app: App;
let page: Page;

before(async () => {
  app = await startApp();
  page = app.page;
});
after(() => app?.close());

/** What has the focus: its text or name, whichever tells it apart. */
const focused = () =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return el.id || el.getAttribute('aria-label') || el.textContent!.trim();
  });
const focusIsIn = (selector: string) =>
  page.evaluate((s) => Boolean(document.activeElement?.closest(s)), selector);
const press = async (...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};

describe('with the keyboard alone', () => {
  beforeEach(async () => {
    await page.goto('about:blank');
    await page.goto(`${app.url}#/search`);
    await page.waitForSelector('.doc');
  });
  afterEach(() => assert.deepEqual(app.troubles(), []));

  test('one can skip to the contents', async () => {
    await press('Tab', 'Enter');
    assert.equal(await focused(), 'main');
    await press('Tab');
    assert.ok(await focusIsIn('#main'));
  });

  test('a document is opened, read and closed, and one is back on its card', async () => {
    await page.focus('.doc-open >> nth=2');
    const card = await focused();
    await press('Enter');
    await page.waitForSelector('#record-read');
    assert.ok(await focusIsIn('#viewer'));
    // However far one goes, the focus does not slip underneath.
    for (let i = 0; i < 40; i++) {
      await press('Tab');
      assert.ok(await focusIsIn('#viewer, body:not(:has(:focus))'), await focused());
    }
    await press('Escape');
    await page.waitForSelector('#viewer', { state: 'hidden' });
    assert.equal(await focused(), card);
  });

  test('after moving on to another document, one is back on that one', async () => {
    await page.focus('.doc-open >> nth=0');
    await press('Enter');
    await page.waitForSelector('#record-read');
    const title = await page.textContent('#viewer-title');
    await press('ArrowRight');
    await page.waitForFunction((t) => document.getElementById('viewer-title')!.textContent !== t, title);
    await press('Escape');
    await page.waitForSelector('#viewer', { state: 'hidden' });
    assert.equal(await focused(), await page.getAttribute('.doc-open >> nth=1', 'id'));
  });

  test('a long text is scrolled', async () => {
    const id = (app.db.prepare("SELECT id FROM document WHERE path LIKE '%libro.pdf'").get() as { id: number }).id;
    await page.focus(`#open-${id}`);
    await press('Enter');
    await page.waitForSelector('#viewer-pdf:not([hidden]) .pdf-sheet, #viewer-pdf:not([hidden]) canvas');
    assert.equal(await focused(), 'viewer-pdf');
    await press('PageDown');
    await page.waitForFunction(() => document.getElementById('viewer-pdf')!.scrollTop > 100);
  });

  test('the arrows go through the cards', async () => {
    const ids = await page.$$eval('.doc-open', (all) => all.map((x) => x.id));
    const columns = await page.$$eval('.doc', (all) => {
      const top = all[0]!.getBoundingClientRect().top;
      return all.filter((x) => x.getBoundingClientRect().top === top).length;
    });
    await page.focus('.doc-open >> nth=0');
    await press('ArrowRight');
    assert.equal(await focused(), ids[1]);
    await press('ArrowDown');
    assert.equal(await focused(), ids[1 + columns]);
    await press('ArrowUp', 'ArrowLeft', 'ArrowLeft');
    assert.equal(await focused(), ids[0]);
  });

  test('several documents are ticked and edited together', async () => {
    await page.focus('.doc-open >> nth=0');
    await press('x', 'ArrowRight', 'ArrowRight', 'Shift+X');
    const ticked = () => page.$$eval('.doc-select[aria-checked="true"]', (all) => all.length);
    assert.equal(await ticked(), 3);
    // The box itself too.
    await page.focus('.doc-select >> nth=1');
    await press('Space');
    assert.equal(await ticked(), 2);

    await page.focus('[data-batch="edit"]');
    await press('Enter');
    await page.waitForSelector('[data-batch-field]');
    assert.ok(await focusIsIn('[data-batch-field="record_type"]'));
    for (let i = 0; i < 40; i++) {
      await press('Tab');
      assert.ok(await focusIsIn('#batch-panel, body:not(:has(:focus))'), await focused());
    }
    await press('Escape');
    await page.waitForSelector('#batch-panel', { state: 'detached' });
    assert.ok(await focusIsIn('[data-batch="edit"]'));
  });

  test('the side browser is gone through without losing the place', async () => {
    await page.focus('[data-tree="record-types"]');
    await press('Enter');
    const node = '[data-record-exp="baptism"][data-key]';
    await page.waitForSelector(node);
    await page.focus(node);
    await press('ArrowRight');
    assert.equal(await page.getAttribute(node, 'aria-expanded'), 'true');
    await press('Enter');
    await page.waitForFunction(() => document.querySelector('.search-summary strong')?.textContent === '3');
    await page.waitForSelector(`${node}.active`);
    assert.ok(await focusIsIn(node));
    await press('ArrowLeft');
    assert.equal(await page.getAttribute(node, 'aria-expanded'), 'false');
  });

  test('putting the browser away does not change its tab', async () => {
    await page.focus('[data-tree="folders"]');
    await press('Enter');
    await page.focus('#collapse-panel');
    await press('Enter');
    await page.focus('#expand-panel');
    await press('Enter');
    assert.equal(await page.getAttribute('[data-tree="folders"]', 'aria-pressed'), 'true');
    await page.waitForSelector('[data-unit-exp]');
  });
});

describe('the Places screen', () => {
  afterEach(() => assert.deepEqual(app.troubles(), []));
  const row = (name: string) => `.mg-list .mg-row:has(strong:text-is("${name}"))`;

  before(async () => {
    const ids = app.db.prepare('SELECT id FROM document ORDER BY id').all() as Array<{ id: number }>;
    for (const [i, place] of ['Ayora', 'Ayora', 'Ybi', 'Ibi', 'Villa de Ayora'].entries()) {
      app.db
        .prepare(`INSERT INTO description (document_id, place) VALUES (?, ?)
                  ON CONFLICT (document_id) DO UPDATE SET place = excluded.place`)
        .run(ids[i]!.id, place);
    }
    app.db.exec("INSERT INTO place (name, match_key) VALUES ('Ay', 'AY')");
    await page.goto('about:blank');
    await page.goto(`${app.url}#/places`);
    await page.waitForSelector('.mg-list');
  });

  test('several are merged into one', async () => {
    await page.check(`${row('Ayora')} input`);
    await page.check(`${row('Villa de Ayora')} input`);
    page.once('dialog', (d) => void d.accept());
    await page.click('[data-mg="merge"]');
    await page.waitForSelector(`${row('Ayora')}:has-text("3 documents"):has-text("«Villa de Ayora»")`);
    assert.equal(await page.locator(row('Villa de Ayora')).count(), 0);
  });

  test('those written by ear are brought together', async () => {
    await page.click('.mg-alike summary');
    await page.click('[data-mg="alike"]');
    assert.deepEqual((await page.locator('#mg-into option').allTextContents()).sort(), ['Ibi', 'Ybi']);
    await page.click('[data-mg="none"]');
  });

  test('one is corrected and completed', async () => {
    await page.click(`${row('Ybi')} [data-mg="edit"]`);
    await page.fill('.mg-form [name="name"]', 'Onil');
    await page.fill('.mg-form [name="province"]', 'Alicante');
    await page.press('.mg-form [name="province"]', 'Enter');
    await page.waitForSelector(`${row('Onil')}:has-text("Alicante")`);
    assert.equal(await focused(), 'Edit Onil');
  });

  test('the unused ones are deleted', async () => {
    page.once('dialog', (d) => void d.accept());
    await page.click('[data-mg="unused"]');
    await page.waitForSelector(row('Ay'), { state: 'detached' });
    await page.waitForSelector(row('Ayora'));
  });

  test('its documents are one click away', async () => {
    await page.click(`${row('Ayora')} .mg-count`);
    await page.waitForFunction(() => document.querySelector('.search-summary strong')?.textContent === '3');
    await page.goBack();
    await page.waitForSelector('.mg-list');
  });

  test('a provenance is created, and deleted', async () => {
    await page.click('[data-places-view="provenances"]');
    await page.click('[data-mg="new"]');
    await page.fill('.mg-form [name="name"]', 'Diocesan Archive');
    await page.selectOption('.mg-form [name="acquisition"]', 'own_photo');
    await page.press('.mg-form [name="name"]', 'Enter');
    await page.waitForSelector(`${row('Diocesan Archive')}:has-text("Photographed by me")`);
    page.once('dialog', (d) => void d.accept());
    await page.click(`${row('Diocesan Archive')} [data-mg="delete"]`);
    await page.waitForSelector(row('Diocesan Archive'), { state: 'detached' });
  });
});
