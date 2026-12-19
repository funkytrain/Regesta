import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { startApp, type App } from './app.ts';
import { writeSetting } from '../../src/server/db.ts';

/**
 * A new installation: nothing indexed, no folder, nothing chosen. Home walks
 * through what has to be decided.
 */

let app: App;
let page: Page;

before(async () => {
  app = await startApp({ unindexed: true });
  page = app.page;
});
after(() => app?.close());

describe('the first use', () => {
  afterEach(() => assert.deepEqual(app.troubles(), []));

  test('it asks the language of the file names, then the folder, then reads', async () => {
    await page.goto(app.url + '#/home');
    await page.waitForSelector('.welcome');
    assert.match(await page.textContent('.welcome') ?? '', /Step 1 of 3/);

    // The browser is in English: that is where it starts, not where it ends.
    assert.equal(await page.inputValue('#welcome-profile'), 'en-parish');
    await page.selectOption('#welcome-profile', 'es-parish');
    await page.click('[data-welcome="profile"]');

    await page.waitForSelector('#welcome-folder');
    assert.match(await page.textContent('.welcome') ?? '', /Step 2 of 3/);
    await page.click('[data-welcome="folder"]');

    await page.waitForSelector('.welcome.done', { timeout: 30_000 });
    assert.match(await page.textContent('.welcome') ?? '', /documents are in the catalogue/);

    // It was the Spanish vocabulary that read the names.
    const profiles = await (await fetch(app.url + 'api/profiles')).json();
    assert.equal(profiles.active.id, 'es-parish');
    assert.equal(profiles.active.source, 'setting');
    const summary = await (await fetch(app.url + 'api/summary')).json();
    assert.ok(summary.documents >= 6);
    assert.ok(summary.byType.some((t: { type: string }) => t.type === 'baptism'));
  });

  test('the guide can be closed, and stays closed', async () => {
    await page.click('[data-welcome="close"]');
    assert.equal((await page.textContent('#welcome'))?.trim(), '');
    await page.reload();
    await page.waitForSelector('#folder-panel .gramps-panel');
    assert.equal((await page.textContent('#welcome'))?.trim(), '');
  });

  test('in a demo archive it says that everything is made up', async () => {
    writeSetting(app.db, 'demo', '1');
    try {
      await page.reload();
      await page.waitForSelector('.welcome.demo');
      assert.match(await page.textContent('.welcome') ?? '', /demo archive/);
    } finally {
      app.db.prepare("DELETE FROM setting WHERE key = 'demo'").run();
    }
  });
});
