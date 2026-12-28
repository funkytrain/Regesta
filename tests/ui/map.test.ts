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
  await page.waitForSelector('.cmap path.linked', { state: 'attached' });
  assert.deepEqual(
    (db.prepare('SELECT role, certainty FROM link').all() as object[]).map((r) => ({ ...r })),
    [{ role: 'godfather', certainty: 'certain' }],
  );

  await page.click('[data-map-reject]');
  await page.click('[data-map-undo]');
  await page.waitForSelector('[data-map-person]');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM match_rejection').get() as { n: number }).n, 0);

  await page.click('.cmap-node.person:has-text("Pedro Soler")');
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

test('on a phone, the map is told in words and nothing is wider than the screen', async () => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${app.url}#/map?at=person:I0006`);
  await page.waitForSelector('.cmap-outline');
  assert.ok(await page.locator('.cmap-scroll').isHidden());
  assert.equal(await page.locator('.cmap-outline > li').count(), 2);
  assert.ok(await page.evaluate(() => {
    const main = document.getElementById('main')!;
    return main.scrollWidth <= main.clientWidth;
  }));
  await page.click('.cmap-outline div .map-link:has-text("Pedro Soler")');
  await page.waitForSelector('h1:has-text("Pedro Soler")');
  assert.deepEqual(app.troubles(), []);
});
