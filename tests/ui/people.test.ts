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
