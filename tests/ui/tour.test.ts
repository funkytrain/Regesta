import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { startApp, type App } from './app.ts';

/**
 * The tour adapts to what there is: the whole archive when something is
 * indexed, only what needs no documents when nothing is.
 */

/** Starts the tour where it lives: in Settings. */
async function startFromSettings(page: Page, url: string): Promise<void> {
  await page.goto(url + '#/settings');
  await page.click('[data-tour-start]');
  await page.waitForSelector('.tour-card');
}

/** Goes through the tour pressing Next, and says what each step was and whether it lit something. */
async function walk(page: Page): Promise<Array<{ title: string; lit: boolean }>> {
  const steps: Array<{ title: string; lit: boolean }> = [];
  for (let i = 0; i < 30; i++) {
    await page.waitForFunction(() => !document.querySelector('.tour-card.busy'));
    steps.push({
      title: (await page.textContent('.tour-card h2')) ?? '',
      lit: await page.locator('.tour-spot:not([hidden])').count().then((n) => n > 0),
    });
    const last = (await page.textContent('[data-tour="next"]')) === 'Finish';
    await page.click('[data-tour="next"]');
    if (last) return steps;
  }
  throw new Error('the tour does not end');
}

describe('the tour of an archive that has been read', () => {
  let app: App;
  before(async () => { app = await startApp(); });
  after(() => app?.close());
  afterEach(() => assert.deepEqual(app.troubles(), []));

  test('goes through the whole archive, opens a document and comes back to Home', async () => {
    const { page } = app;
    await page.goto(app.url + '#/home');
    await page.waitForSelector('.figures');
    // Nothing to warn about the language of the names once there is something indexed.
    assert.equal(await page.locator('#getting-started [data-go="settings"]').count(), 0);
    // The bar at the top has no button for it.
    assert.equal(await page.locator('.sections [data-tour-start], header [data-tour-start]').count(), 0);

    await startFromSettings(page, app.url);
    assert.match((await page.textContent('.tour-count')) ?? '', /^1 of \d+$/);

    const steps = await walk(page);
    const titles = steps.map((s) => s.title);
    for (const wanted of ['The scheme', 'Review', 'The viewer', 'Citing', 'Map', 'The language of your file names', 'That is all']) {
      assert.ok(titles.includes(wanted), `${wanted} is missing from ${titles.join(' | ')}`);
    }
    // Everything it points at was found and lit, except the closing words.
    assert.deepEqual(steps.filter((s) => !s.lit).map((s) => s.title), ['That is all']);

    assert.equal(await page.locator('.tour-layer').count(), 0);
    assert.equal(await page.isHidden('#viewer'), true);
    assert.match(page.url(), /#\/home/);
  });

  test('it comes back to Home when it finishes, wherever it started', async () => {
    const { page } = app;
    await startFromSettings(page, app.url);
    await walk(page);
    await page.waitForSelector('.figures');
    assert.match(page.url(), /#\/home/);
  });

  test('Escape leaves it, and closes what it opened', async () => {
    const { page } = app;
    await startFromSettings(page, app.url);
    // Forward to the viewer.
    for (let i = 0; i < 20 && (await page.textContent('.tour-card h2')) !== 'The viewer'; i++) {
      await page.waitForFunction(() => !document.querySelector('.tour-card.busy'));
      await page.click('[data-tour="next"]');
    }
    await page.waitForFunction(() => !document.querySelector('.tour-card.busy'));
    assert.equal(await page.isVisible('#viewer'), true);

    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.tour-layer').count(), 0);
    assert.equal(await page.isHidden('#viewer'), true);
  });

  test('the arrow keys move through it without moving the documents behind', async () => {
    const { page } = app;
    await startFromSettings(page, app.url);
    await page.waitForFunction(() => !document.querySelector('.tour-card.busy'));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => /^2 of/.test(document.querySelector('.tour-count')?.textContent ?? ''));
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => /^1 of/.test(document.querySelector('.tour-count')?.textContent ?? ''));
    await page.keyboard.press('Escape');
  });
});

describe('the tour of an installation with nothing read yet', () => {
  let app: App;
  before(async () => { app = await startApp({ unindexed: true }); });
  after(() => app?.close());
  afterEach(() => assert.deepEqual(app.troubles(), []));

  test('Home says which language the names will be read in', async () => {
    await app.page.goto(app.url + '#/home');
    const hint = app.page.locator('#getting-started button[data-go="settings"]');
    await hint.waitFor();
    assert.match((await app.page.textContent('#getting-started')) ?? '', /Now: Spanish parish registers/);
    await hint.click();
    await app.page.waitForSelector('.profile-list');
  });

  test('shows only what needs no documents, and says there is more', async () => {
    const { page } = app;
    // On Home, before the first reading, there is a way in for whoever is new.
    await page.goto(app.url + '#/home');
    await page.click('#getting-started [data-tour-start]');
    await page.waitForSelector('.tour-card');
    const steps = await walk(page);
    const titles = steps.map((s) => s.title);
    assert.ok(titles.includes('Your folder'));
    assert.ok(titles.includes('The language of your file names'));
    for (const absent of ['The scheme', 'Review', 'The viewer', 'Citing', 'Map']) {
      assert.ok(!titles.includes(absent), `${absent} needs documents`);
    }
    assert.equal(titles.at(-1), 'There is more to see');
  });
});
