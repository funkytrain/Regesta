import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startApp, type App } from './app.ts';

/** Linking a person from the record of a document, among namesakes. */

let app: App;
let dir: string;
let tree: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-ui-people-'));
  tree = join(dir, 'sqlite.db');
  const bd = new DatabaseSync(tree);
  bd.exec(`CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT);
           CREATE TABLE family (handle TEXT, gramps_id TEXT, json_data TEXT);
           CREATE TABLE event  (handle TEXT, gramps_id TEXT, json_data TEXT);
           INSERT INTO person VALUES ('h1', 'I1', 'Ana', 'Gil', '{}');
           INSERT INTO person VALUES ('h2', 'I2', 'Ana', 'Gil', '{}');
           INSERT INTO person VALUES ('h3', 'I3', 'Bruno', 'Gil', '{}');
           INSERT INTO family VALUES ('f1', 'F1',
             '{"father_handle":"h3","child_ref_list":[{"ref":"h1"}]}');`);
  bd.close();
  // The server inherits it.
  process.env.REGESTA_GRAMPS_ROOTS = dir;
  app = await startApp();
});
after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the arrows go through the matches, and each says who they were', async () => {
  const { page, url } = app;
  await page.goto(`${url}#/settings`);
  await page.fill('#gramps-path', tree);
  await page.click('#form-gramps button');
  await page.waitForSelector('#gramps-state:has-text("3 people")');

  await page.goto(`${url}#/`);
  await page.click('.doc:has-text("ANA GIL") .doc-open');
  await page.click('#record-edit');
  await page.fill('#gramps-q', 'Ana Gil');
  await page.waitForSelector('#gramps-results [data-link-to="I2"]');

  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.linkTo ?? document.activeElement!.id);
  const card = (text: string) => page.waitForSelector(`.person-card:has-text("${text}")`);

  await page.press('#gramps-q', 'ArrowDown');
  assert.equal(await focused(), 'I1');
  await card('Bruno Gil');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(), 'I2');
  await card('Nothing else recorded in the tree.');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), 'gramps-q');
  assert.equal(await page.locator('.person-card').count(), 0);

  // Escape on a match goes back to the field, not out of the document.
  await page.press('#gramps-q', 'ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'gramps-q');
  assert.ok(await page.isVisible('#viewer'));

  // The mouse shows it too, and linking takes it away.
  await page.hover('#gramps-results [data-link-to="I1"]');
  await card('Parents');
  await page.click('#gramps-results [data-link-to="I1"]');
  await page.waitForSelector('#field-gramps .gramps-person');
  assert.equal(await page.locator('.person-card').count(), 0);
  assert.deepEqual(app.troubles(), []);
});

test('local people are renamed, merged, and found to be in the tree', async () => {
  const { page, db, url } = app;
  const ids = (db.prepare('SELECT id FROM document ORDER BY id LIMIT 3').all() as Array<{ id: number }>).map((d) => d.id);
  const link = (document: number, name: string) => fetch(`${url}api/gramps/link`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ document, name }),
  });
  for (const [i, name] of ['Bruno Tormo', 'Bruno Tormo Salcedo', 'Bruno Gyl'].entries()) await link(ids[i]!, name);

  const row = (name: string) => `.mg-list .mg-row:has(strong:text-is("${name}"))`;
  await page.goto(`${url}#/people?view=linked`);
  await page.waitForSelector(row('Bruno Tormo'));
  // Whoever is in the tree is corrected there.
  assert.equal(await page.locator(`${row('Ana Gil')} [data-mg="edit"]`).count(), 0);

  // An accent alone, which typing the name again could not correct.
  await page.click(`${row('Bruno Tormo')} [data-mg="edit"]`);
  await page.fill('.mg-form [name="name"]', 'Bruno Tórmo');
  await page.press('.mg-form [name="name"]', 'Enter');
  await page.waitForSelector(row('Bruno Tórmo'));

  // A name already recorded: they are merged, if told to.
  await page.click(`${row('Bruno Tórmo')} [data-mg="edit"]`);
  await page.fill('.mg-form [name="name"]', 'Bruno Tormo Salcedo');
  page.once('dialog', (d) => void d.accept());
  await page.press('.mg-form [name="name"]', 'Enter');
  await page.waitForSelector(`${row('Bruno Tormo Salcedo')}:has-text("2 documents"):has-text("«Bruno Tórmo»")`);

  // Looked for in the tree, with the arrows and the card.
  await page.click(`${row('Bruno Gyl')} [data-mg="edit"]`);
  await page.fill('.mg-search input', 'bruno');
  await page.waitForSelector('.mg-found [data-tree-person="I3"]');
  await page.press('.mg-search input', 'Enter');
  assert.equal(await page.locator('.mg-search').count(), 1);
  await page.press('.mg-search input', 'ArrowDown');
  await page.waitForSelector('.person-card:has-text("Nothing else recorded")');
  page.once('dialog', (d) => void d.accept());
  await page.keyboard.press('Enter');
  await page.waitForSelector(`${row('Bruno Gil')}:has-text("I3"):has-text("«Bruno Gyl»")`);

  // Ticked with someone of the tree, that is who stays; two of them, nobody.
  await page.check(`${row('Bruno Tormo Salcedo')} input`);
  await page.check(`${row('Bruno Gil')} input`);
  assert.deepEqual(await page.locator('#mg-into option').allTextContents(), ['Bruno Gil (I3)']);
  await page.check(`${row('Ana Gil')} input`);
  await page.waitForSelector('.mg-merge:has-text("can only be merged in Gramps")');
  await page.click('[data-mg="none"]');

  await page.click(`${row('Bruno Tormo Salcedo')} .mg-count`);
  await page.waitForFunction(() => document.querySelector('.search-summary strong')?.textContent === '2');
  // The refusal that offered to merge is the only thing that went wrong.
  assert.deepEqual(app.troubles().filter((t) => !t.includes('409')), []);
});
