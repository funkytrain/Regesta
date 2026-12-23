import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startApp, type App } from './app.ts';

/** Connecting the tree from Settings, and what is said when it goes wrong. */

let app: App;
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-ui-tree-'));
  // The server inherits it.
  process.env.REGESTA_GRAMPS_ROOTS = dir;
  app = await startApp();
});
after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('a tree that cannot be read is said, and the one there was goes on', async () => {
  const { page } = app;
  const tree = join(dir, 'sqlite.db');
  const bd = new DatabaseSync(tree);
  bd.exec(`CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT);
           INSERT INTO person VALUES ('h1', 'I1', 'Ana', 'Soler', '{}');`);
  bd.close();
  const wrong = join(dir, 'notes.txt');
  writeFileSync(wrong, 'Not a tree');

  const connect = async (path: string) => {
    await page.fill('#gramps-path', path);
    await page.click('#form-gramps button');
  };
  const says = (text: string) => page.waitForSelector(`#gramps-state:has-text("${text}")`);

  await page.goto(`${app.url}#/settings`);
  await page.waitForSelector('#gramps-path');
  await connect(join(tmpdir(), 'sqlite.db'));
  await says('Add the folder to REGESTA_GRAMPS_ROOTS');
  await connect(wrong);
  await says('does not contain a readable tree');
  await connect(tree);
  await says('1 people');
  assert.equal(await page.locator('#form-gramps').count(), 0, 'nothing to fix: no form');

  // Something else takes the place of the tree.
  writeFileSync(tree, 'Not a tree');
  await page.click('#gramps-refresh');
  await says('does not contain a readable tree');
  await says('The copy there was is still in use.');
  await says('1 people');
  // And the path can be put right from there.
  assert.equal(await page.inputValue('#gramps-path'), tree);

  // The browser logs the three answers that say no, and nothing else.
  const troubles = app.troubles();
  assert.equal(troubles.length, 3, troubles.join('\n'));
  assert.ok(troubles.every((t) => /status of (403|422)/.test(t)), troubles.join('\n'));
});
