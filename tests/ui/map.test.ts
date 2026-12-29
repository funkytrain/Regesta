import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, type App } from './app.ts';
import { writeDemoTree } from '../../src/demo/tree.ts';

/** Walking the map, and deciding on what it proposes. */

let app: App;
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-ui-map-'));
  process.env.REGESTA_GRAMPS_ROOTS = dir;
  app = await startApp();
});
after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('without a tree it says what is needed', async () => {
  await app.page.goto(`${app.url}#/map`);
  await app.page.waitForSelector('.review-end:has-text("The Gramps tree is needed")');
  assert.deepEqual(app.troubles(), []);
});

test('from a finding to the person, the role, and back', async () => {
  const { page, db } = app;
  // Two records of the archive say more than their file names.
  const [one, two] = db.prepare("SELECT id FROM document WHERE extension = '.jpg' ORDER BY id LIMIT 2").all() as Array<{ id: number }>;
  const describe = db.prepare('INSERT INTO description (document_id, record_type, date, people, transcription) VALUES (?, ?, ?, ?, ?)');
  describe.run(one!.id, 'baptism', '1601', '', 'Hijo de Pedro Soler y Ana Miró. Padrino Gaspar Vidal.');
  describe.run(two!.id, 'baptism', '1603', '', 'Hija de Pedro Soler y Ana Miró. Padrino Gaspar Vidal.');
  const tree = join(dir, 'sqlite.db');
  writeDemoTree(tree, 'es');
  const connected = await fetch(`${app.url}api/gramps/connect`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: tree }),
  });
  assert.equal(connected.status, 200);

  await page.goto(`${app.url}#/home`);
  await page.click('.sections [data-go="map"]');
  await page.click('.map-row:has-text("Gaspar Vidal")');
  await page.waitForSelector('.cmap-node.center:has-text("Gaspar Vidal")');
  assert.match(page.url(), /#\/map\?at=person%3AI0006$/);
  assert.equal(await page.locator('.cmap-node.stranger').count(), 2);

  // It cannot be linked without saying in what role.
  const first = page.locator('[data-map-person]').first();
  assert.ok(await first.locator('[data-map-accept]').isHidden());
  await first.locator('[data-map-role]').selectOption('godfather');
  await first.locator('[data-map-accept]').click();
  await page.waitForSelector('.cmap g.linked', { state: 'attached' });
  assert.deepEqual(
    (db.prepare('SELECT role, certainty FROM link').all() as object[]).map((r) => ({ ...r })),
    [{ role: 'godfather', certainty: 'certain' }],
  );

  await page.click('[data-map-reject]');
  await page.click('[data-map-undo]');
  await page.waitForSelector('[data-map-person]');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM match_rejection').get() as { n: number }).n, 0);

  await page.click('.cmap-node.person:has-text("Pedro Soler") .cn-main');
  await page.waitForSelector('.cmap-node.center:has-text("Pedro Soler")');
  await page.goBack();
  await page.waitForSelector('.cmap-node.center:has-text("Gaspar Vidal")');

  await page.fill('.map-head [data-map-find]', 'rosa');
  await page.click('.map-found button:has-text("Rosa Soler")');
  await page.waitForSelector('h1:has-text("Rosa Soler")');
  assert.deepEqual(app.troubles(), []);
});

test('what ties one person to another', async () => {
  const { page } = app;
  await page.goto(`${app.url}#/map?at=person:I0006`);
  await page.fill('.map-ask [data-map-find]', 'pedro soler');
  await page.click('.map-ask .map-found button:has-text("I0000")');
  await page.waitForSelector('h1:has-text("What ties Gaspar Vidal to Pedro Soler")');
  assert.equal(await page.locator('.map-path').count(), 2);
  assert.deepEqual(app.troubles(), []);
});

test('from the record of a document to its map, and Back to it', async () => {
  const { page, db } = app;
  const { id } = db.prepare("SELECT document_id AS id FROM description WHERE date = '1603'").get() as { id: number };
  await page.goto(`${app.url}#/search?doc=${id}`);
  await page.click('.record-map');
  await page.waitForSelector('.cmap-node.center.document');
  assert.ok(await page.locator('#viewer').isHidden());
  await page.goBack();
  await page.waitForSelector('#viewer .record-map');
  assert.deepEqual(app.troubles(), []);
});

test('zooming, dragging and the card', async () => {
  const { page } = app;
  await page.goto(`${app.url}#/map?at=person:I0006`);
  await page.waitForSelector('.cmap-view');
  const zoom = async () => Number.parseInt((await page.textContent('[data-map-zoom="fit"]'))!, 10);
  const box = async (name: string) => (await page.locator(`.cmap-node:has-text("${name}")`).first().boundingBox())!;
  const line = () => page.locator('g[data-line="0"] .ink').getAttribute('d');
  const fitted = await zoom();

  await page.click('[data-map-zoom="in"]');
  assert.ok((await zoom()) > fitted);

  // With the wheel, what is pointed at stays put.
  const before = await box('Gaspar Vidal');
  const [x, y] = [before.x + before.width / 2, before.y + before.height / 2];
  await page.mouse.move(x, y);
  const was = await zoom();
  await page.mouse.wheel(0, -60);
  await page.waitForFunction((z) => Number.parseInt(document.querySelector('[data-map-zoom="fit"]')!.textContent!, 10) > z, was);
  assert.equal(await page.evaluate(() => document.getElementById('main')!.scrollTop), 0);
  const after = await box('Gaspar Vidal');
  assert.ok(Math.abs(after.x + after.width / 2 - x) < 3 && Math.abs(after.y + after.height / 2 - y) < 3);
  await page.click('[data-map-zoom="fit"]');
  assert.equal(await zoom(), fitted);

  // Whoever is scrolling the page goes on scrolling it when the map comes under
  // the pointer, and zooms after a pause.
  const wheel = (selector: string, at: number) => page.evaluate(([s, t]) => {
    const e = new WheelEvent('wheel', { deltaY: -60, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'timeStamp', { value: t });
    document.querySelector(s as string)!.dispatchEvent(e);
  }, [selector, at] as const);
  const later = (await page.evaluate(() => performance.now())) + 10_000;
  await wheel('h1', later);
  await wheel('.cmap-view', later + 100);
  await wheel('.cmap-view', later + 300);
  assert.equal(await zoom(), fitted);
  await wheel('.cmap-view', later + 900);
  assert.ok((await zoom()) > fitted);
  await page.click('[data-map-zoom="fit"]');

  const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx / 2, from.y + dy / 2);
    await page.mouse.move(from.x + dx, from.y + dy);
    await page.mouse.up();
  };
  // A box goes alone, takes its lines along, and is not pressed by it.
  const [pedro, ana] = [await box('Pedro Soler'), await box('Ana Mir')];
  const path = await page.locator('g[data-line] .ink').evaluateAll((all) => all.map((p) => p.getAttribute('d')).join());
  await drag({ x: pedro.x + 20, y: pedro.y + 20 }, 60, -40);
  assert.ok(Math.abs((await box('Pedro Soler')).x - pedro.x - 60) < 3);
  assert.ok(Math.abs((await box('Ana Mir')).x - ana.x) < 1);
  assert.notEqual(await page.locator('g[data-line] .ink').evaluateAll((all) => all.map((p) => p.getAttribute('d')).join()), path);
  assert.match(page.url(), /I0006$/);
  assert.ok(await line());

  // The sheet takes everything along.
  const frame = (await page.locator('.cmap-view').boundingBox())!;
  await drag({ x: frame.x + 8, y: frame.y + 8 }, 50, 30);
  assert.ok(Math.abs((await box('Ana Mir')).x - ana.x - 50) < 3);

  // Whoever is pointed at: how many documents, and what the tree has of them.
  await page.hover('.cmap-node:has-text("Ana Mir")');
  await page.waitForSelector('.map-card:has-text("1578")');
  assert.match((await page.textContent('.map-card'))!, /In 2 documents of the archive/);
  await page.hover('.cmap-node.document');
  await page.waitForSelector('.map-card:has-text("Padrino Gaspar Vidal")');
  assert.deepEqual(app.troubles(), []);
});

test('a document of the map opens on being pressed, and its corner centres it', async () => {
  const { page } = app;
  await page.goto(`${app.url}#/map?at=person:I0006`);
  await page.click('.cmap-node.document .cn-main');
  await page.waitForSelector('#viewer .record-map');
  await page.goBack();
  await page.waitForSelector('#viewer', { state: 'hidden' });
  await page.hover('.cmap-node.document');
  await page.click('.cmap-node.document .cn-center');
  await page.waitForSelector('.cmap-node.center.document');
  assert.deepEqual(app.troubles(), []);
});

test('what is confirmed is stored alike from the People screen and from the map', async () => {
  const { page, db } = app;
  const [one, two] = db.prepare("SELECT id FROM document WHERE extension = '.jpg' ORDER BY id LIMIT 2 OFFSET 2").all() as Array<{ id: number }>;
  const describe = db.prepare("INSERT INTO description (document_id, record_type, date, people) VALUES (?, 'baptism', ?, ?)");
  describe.run(one!.id, '1788', 'Rosa Soler');
  describe.run(two!.id, '1799', 'Roque Vidal');
  const linked = (id: number) => ({
    ...db.prepare('SELECT v.role, v.certainty FROM link v JOIN entry e ON e.id = v.entry_id WHERE e.document_id = ?').get(id),
  });

  // Nobody has reviewed the file name, so it is only probable until confirmed.
  await page.goto(`${app.url}#/people`);
  await page.waitForSelector('.sug-option:has-text("Rosa Soler") .cert-probable');
  await page.click('#sug-accept');
  await page.waitForSelector('.sug-option:has-text("Roque Vidal")');
  assert.deepEqual(linked(one!.id), { role: 'subject', certainty: 'certain' });

  // The same proposal in the map comes with the role the other screen gives.
  await page.goto(`${app.url}#/map?at=person:I0012`);
  await page.waitForSelector('[data-map-person]');
  assert.equal(await page.inputValue('[data-map-role]'), 'subject');
  await page.click('[data-map-accept]');
  await page.waitForSelector('.cmap g.linked', { state: 'attached' });
  assert.deepEqual(linked(two!.id), { role: 'subject', certainty: 'certain' });
  assert.deepEqual(app.troubles(), []);
});

test('on a phone, the map is told in words and nothing is wider than the screen', async () => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${app.url}#/map?at=person:I0006`);
  await page.waitForSelector('.cmap-outline');
  assert.ok(await page.locator('.cmap-view').isHidden());
  assert.equal(await page.locator('.cmap-outline > li').count(), 2);
  assert.ok(await page.evaluate(() => {
    const main = document.getElementById('main')!;
    return main.scrollWidth <= main.clientWidth;
  }));
  // What is certain and what is not, told apart also here.
  assert.equal(await page.locator('.cmap-outline > li > .map-link.linked[title="Linked by you"]').count(), 1);
  assert.equal(await page.locator('.cmap-outline > li > .map-link.deduced, .cmap-outline > li > .map-link.uncertain').count(), 1);
  assert.ok(await page.locator('.map-legend .linked').isVisible());
  await page.click('.cmap-outline div .map-link:has-text("Pedro Soler")');
  await page.waitForSelector('h1:has-text("Pedro Soler")');
  assert.deepEqual(app.troubles(), []);
});

test('on a phone, the drawing on request, and on turning it', async () => {
  const { page } = app;
  const view = page.locator('.cmap-view');
  const centred = () => page.waitForFunction(() => {
    const [a, b] = ['.cmap-view', '.cmap-node.center'].map((s) => document.querySelector(s)!.getBoundingClientRect());
    return a!.width > 0 && Math.hypot(a!.x + a!.width / 2 - b!.x - b!.width / 2, a!.y + a!.height / 2 - b!.y - b!.height / 2) < 2;
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${app.url}#/map?at=person:I0006`);
  await page.click('[data-map-see]:has-text("See the drawing")');
  await page.waitForFunction(() => document.querySelector('[data-map-zoom="fit"]')!.textContent === '80 %');
  assert.ok(await page.locator('.cmap-outline').isHidden());
  assert.ok((await view.boundingBox())!.height >= 200);
  await centred();

  // It stays that way from one map to the next, and the list comes back.
  await page.goto(`${app.url}#/map?at=person:I0000`);
  await page.waitForSelector('.cmap-node.center:has-text("Pedro Soler")');
  assert.ok(await view.isVisible());
  await page.click('[data-map-see]:has-text("See the list")');
  assert.ok(await view.isHidden());

  // On its side it is drawn unasked, and leaves room to scroll the page.
  await page.setViewportSize({ width: 760, height: 340 });
  await view.waitFor({ state: 'visible' });
  assert.ok(await page.locator('[data-map-see]').isHidden());
  await page.waitForFunction(() => {
    const height = document.querySelector<HTMLElement>('.cmap-view')!.offsetHeight;
    return height > 100 && height < document.getElementById('main')!.clientHeight - 50;
  });

  // Moved by hand, the same middle is kept on turning it.
  await page.click('[data-map-zoom="in"]');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.click('[data-map-see]');
  await centred();
  await page.click('[data-map-see]');
  assert.deepEqual(app.troubles(), []);
});
