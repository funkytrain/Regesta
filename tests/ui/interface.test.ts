import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { startApp, type App } from './app.ts';
import { linkPerson } from '../../src/server/people.ts';

let app: App;
let page: Page;

before(async () => {
  app = await startApp();
  page = app.page;
});
after(() => app?.close());

/** Opens an address from scratch, as if it had been typed. */
const go = async (hash: string) => {
  await page.goto('about:blank');
  await page.goto(app.url + hash);
};
const openDocument = async (name: string) => {
  await go('#/search');
  await page.click(`.doc:has-text("${name}")`);
  await page.waitForSelector('#record-read');
};

describe('the interface', () => {
  // Nothing may fail behind the scenes, whatever is being tested.
  afterEach(() => assert.deepEqual(app.troubles(), []));

  for (const screen of ['home', 'search', 'classification', 'review', 'people', 'places', 'gaps', 'duplicates', 'settings']) {
    test(`the ${screen} screen opens`, async () => {
      await go(`#/${screen}`);
      await page.waitForFunction(() => {
        const text = document.getElementById('main')!.textContent!.trim();
        return text !== '' && !/^(Loading|Searching)/.test(text);
      });
      assert.doesNotMatch(await page.textContent('#main') ?? '', /Could not load/);
    });
  }

  test('its fonts come with it', async () => {
    await go('#/home');
    await page.evaluate(() => document.fonts.ready);
    const loaded = await page.evaluate(() =>
      [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replaceAll('"', '')));
    assert.ok(loaded.includes('Inter') && loaded.includes('Spectral'), loaded.join());
  });

  test('filters narrow the list down, and come off one by one', async () => {
    await go('#/search');
    const count = async (n: number) => {
      await page.waitForFunction(
        (n) => document.querySelector('.search-summary strong')?.textContent === String(n), n);
    };
    await count(10);
    await page.selectOption('#sel-type', 'baptism');
    await count(3);
    await page.click('[data-unit-exp]:has-text("Parroquia")');
    await count(2);
    await page.fill('#year-from', '1760');
    await page.press('#year-from', 'Enter');
    await count(1);
    await page.reload();
    await count(1);
    await page.click('[data-drop-filter="unit"]');
    await count(2);
    await page.click('[data-drop-filter="all"]');
    await count(10);
  });

  test('a search with wildcards says which words it found', async () => {
    await go('#/search');
    await page.fill('#q', 'G%RC?A');
    await page.press('#q', 'Enter');
    await page.waitForSelector('.search-expanded');
    assert.match(await page.textContent('.search-expanded') ?? '', /G%RC\?A found: garcia/);
    const names = await page.locator('.doc').allTextContents();
    assert.ok(names.some((n) => /LUIS GARCIA/.test(n)), names.join(' | '));
  });

  test('what is typed survives closing the page at once', async () => {
    await openDocument('ANA GIL');
    await page.click('#record-edit');
    await page.fill('[data-field="notes"]', 'typed and closed');
    await page.reload();
    await page.waitForSelector('#record-read:has-text("typed and closed")');
  });

  test('several documents are edited at once', async () => {
    await go('#/search?unit=1');
    await page.waitForSelector('.doc');
    const unit = app.db.prepare('SELECT unit_id FROM document WHERE path LIKE ?').get('Varios%') as { unit_id: number };
    for (const i of [0, 1]) await page.click(`.doc >> nth=${i} >> .doc-select`);
    await page.click('[data-batch="edit"]');
    await page.selectOption('[data-batch-field="unit_id"]', String(unit.unit_id));
    page.once('dialog', (d) => void d.accept());
    await page.click('#batch-apply');
    await page.waitForSelector('#batch-panel', { state: 'detached' });
    const n = app.db.prepare('SELECT COUNT(*) AS n FROM document WHERE unit_id = ?').get(unit.unit_id);
    assert.deepEqual({ ...n }, { n: 6 });
  });

  describe('the viewer', () => {
    for (const name of ['ANA GIL', 'plano.tif']) {
      test(`shows ${name}`, async () => {
        await openDocument(name);
        await page.waitForFunction(() =>
          (document.getElementById('viewer-img') as HTMLImageElement).naturalWidth === 300);
        assert.equal(await page.isVisible('#viewer-canvas'), true);
      });
    }

    test('keeps its zoom when the side sheet is widened', async () => {
      await openDocument('ANA GIL');
      await page.waitForFunction(() =>
        (document.getElementById('viewer-img') as HTMLImageElement).naturalWidth === 300);
      await page.click('#viewer-in');
      await page.click('#viewer-in');
      const zoomed = await page.textContent('#viewer-zoom');

      const box = (await page.locator('#viewer-handle').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x - 120, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();

      assert.equal(await page.textContent('#viewer-zoom'), zoomed);
      await page.click('#viewer-close');
    });

    test('shows a text', async () => {
      await openDocument('carta.txt');
      await page.waitForSelector('#text-body:has-text("Gaspar Molina")');
    });

    test('finds inside a text with the operators of the search box', async () => {
      await openDocument('carta.txt');
      await page.waitForSelector('#text-body:has-text("Gaspar Molina")');
      await page.click('#viewer-find');
      await page.fill('#df-term', 'G%SPAR O mol?na -cuantos');
      await page.waitForFunction(() => document.querySelectorAll('#text-body mark[data-find]').length === 2);
      assert.deepEqual(await page.locator('#text-body mark[data-find]').allTextContents(), ['Gaspar', 'Molina']);
      await page.fill('#df-term', 'ca%a');
      await page.waitForFunction(() => document.querySelectorAll('#text-body mark[data-find]').length === 1);
      assert.deepEqual(await page.locator('#text-body mark[data-find]').allTextContents(), ['carta']);
      await page.click('#viewer-close');
    });

    test('finds inside a PDF with wildcards', async () => {
      await openDocument('libro.pdf');
      await page.click('#viewer-find');
      await page.fill('#df-term', 'TESTAM%O');
      await page.waitForSelector('.pdf-mark.active');
      assert.equal(await page.locator('.pdf-mark').count(), 1);
      const sheet = page.locator('.pdf-sheet:has(.pdf-mark)');
      assert.match(await sheet.textContent() ?? '', /180 \/ 200/);
      await page.click('#viewer-close');
    });

    test('shows a saved web page', async () => {
      await openDocument('pagina.html');
      await page.frameLocator('#html-frame').locator('h1').waitFor();
    });

    test('opens a long PDF where what was searched for is', async () => {
      await go('#/search?q=testamento');
      await page.click('.doc:has-text("libro.pdf")');
      await page.waitForSelector('.pdf-mark.active');
      const sheet = page.locator('.pdf-sheet:has(.pdf-mark)');
      assert.match(await sheet.textContent() ?? '', /180 \/ 200/);
      await sheet.locator('canvas').waitFor();
      const mark = (await page.locator('.pdf-mark.active').boundingBox())!;
      assert.ok(mark.y > 50 && mark.y < 850, `the match is on screen: ${mark.y}`);

      // What made the browser run out of memory: all the pages before it.
      const drawn = await page.locator('.pdf-sheet canvas').count();
      assert.ok(drawn <= 8, `${drawn} pages drawn`);
    });

    test('enlarges a PDF without losing the place', async () => {
      const sheet = page.locator('.pdf-sheet:has(.pdf-mark)');
      const before = (await sheet.boundingBox())!;
      for (let i = 0; i < 4; i++) await page.click('#pdf-in');
      const after = (await sheet.boundingBox())!;
      assert.ok(after.width > before.width * 1.5, `${before.width} -> ${after.width}`);
      assert.ok(after.y < 900 && after.y + after.height > 0, 'it is still on screen');
      await page.click('#pdf-width');
      await page.waitForFunction(() => document.querySelectorAll('.pdf-sheet canvas').length <= 8);
    });

    test('lets go of a PDF on closing it', async () => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#viewer', { state: 'hidden' });
      assert.equal(await page.locator('.pdf-sheet').count(), 0);
    });
  });

  describe('the review', () => {
    const onScreen = () => page.textContent('.rev-file');

    test('a record dated after opening its image leaves the queue', async () => {
      await go('#/review');
      const first = await onScreen();
      await page.click('#rev-open');
      await page.click('#record-edit');
      await page.fill('[data-field="date"]', '1802-05-14');
      await page.click('#record-edit');
      await page.click('#viewer-close');
      await page.waitForFunction((first) =>
        document.querySelector('.rev-file')?.textContent !== first, first);
    });

    test('«Correct» opens the form without waiting for a slow PDF', async () => {
      app.db.prepare(
        `INSERT INTO suggestion (document_id, record_type, name, confidence, warnings)
         SELECT id, 'baptism', 'GASPAR MOLINA', 0.4, '[]' FROM document WHERE name = 'libro.pdf'`,
      ).run();
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      await page.route(/\/file\/\d+/, async (route) => {
        await held;
        await route.continue();
      });
      try {
        await go('#/review');
        for (let i = 0; i < 10 && (await onScreen()) !== 'libro.pdf'; i++) {
          const was = await onScreen();
          await page.keyboard.press('ArrowRight');
          await page.waitForFunction((was) =>
            document.querySelector('.rev-file')?.textContent !== was, was);
        }
        await page.click('#rev-correct');
        await page.waitForSelector('#record-write', { state: 'visible' });

        // «Done» pressed while the PDF loads is not undone when it arrives.
        await page.click('#record-edit');
        release();
        await page.waitForSelector('.pdf-sheet');
        assert.equal(await page.isVisible('#record-write'), false);
        await page.keyboard.press('Escape');
        await page.waitForSelector('#viewer', { state: 'hidden' });
      } finally {
        release();
        await page.unroute(/\/file\/\d+/);
      }
    });

    test('«Not a record» asks what the document is instead', async () => {
      await go('#/review');
      const first = await onScreen();
      await page.keyboard.press('n');
      await page.waitForSelector('.rev-kinds');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#rev-accept');

      await page.keyboard.press('n');
      await page.keyboard.press('2');
      await page.waitForFunction((first) =>
        document.querySelector('.rev-file')?.textContent !== first, first);
      const d = app.db.prepare(
        `SELECT des.record_type, p.status FROM document d
         JOIN suggestion p ON p.document_id = d.id
         JOIN description des ON des.document_id = d.id WHERE d.name = ?`,
      ).get(first) as { record_type: string; status: string };
      assert.deepEqual({ ...d }, { record_type: 'book', status: 'rejected' });
    });
  });

  test('documents without a place are linked by folder, and the batch undone', async () => {
    app.db.prepare("INSERT INTO place (name) VALUES ('Varios')").run();
    const placed = () => (app.db.prepare(
      `SELECT count(*) AS n FROM description des JOIN document d ON d.id = des.document_id
       WHERE d.path LIKE 'Varios_%' AND des.place = 'Varios'`,
    ).get() as { n: number }).n;
    try {
      await go('#/places?view=detect');
      await page.waitForSelector('.pl-row:has-text("Varios")');
      assert.match(await page.textContent('.pl-row') ?? '', /The folder is called that/);

      await page.click('[data-pl="sure"]');
      await page.waitForSelector('.mg-status:has-text("Linked")');
      assert.equal(placed(), 4);
      assert.equal(await page.locator('.pl-row:has-text("Varios")').count(), 0);

      await page.click('[data-pl="undo"]');
      await page.waitForSelector('.pl-row:has-text("Varios")');
      assert.equal(placed(), 0);
    } finally {
      app.db.prepare("DELETE FROM place_link").run();
      app.db.prepare("DELETE FROM place WHERE name = 'Varios'").run();
    }
  });

  test('a person linked from the queue shows their tree identifier in the record', async () => {
    const doc = app.db.prepare("SELECT id FROM document WHERE name LIKE '%ANA GIL%'").get() as { id: number };
    linkPerson(app.db, doc.id, 'I9999', 'Ana Gil', 'subject', 'certain');
    try {
      await openDocument('ANA GIL');
      const recorded = await page.textContent('.record-recorded') ?? '';
      assert.match(recorded, /Ana Gil/);
      assert.match(recorded, /Gramps\s*I9999/);
    } finally {
      app.db.prepare('DELETE FROM link WHERE entry_id IN (SELECT id FROM entry WHERE document_id = ?)').run(doc.id);
      app.db.prepare('DELETE FROM entry WHERE document_id = ?').run(doc.id);
      app.db.prepare("DELETE FROM person WHERE gramps_id = 'I9999'").run();
    }
  });

  test('the profile of the file names is chosen in Settings, after seeing what it would change', async () => {
    await go('#/settings');
    await page.waitForSelector('input[name="profile"]');
    assert.match(await page.textContent('.settings-now') ?? '', /Spanish parish registers.*the default/);
    assert.equal(await page.locator('input[name="profile"]').count(), 4);
    assert.equal(await page.isChecked('input[value="es-parish"]'), true);

    try {
      await page.check('input[value="en-parish"]');
      await page.waitForSelector('#profile-apply');
      assert.match(await page.textContent('#profile-change') ?? '', /Change to English parish registers/);
      // Looking is not changing.
      assert.match(await page.textContent('.settings-now') ?? '', /the default/);

      await page.click('#profile-cancel');
      assert.equal(await page.locator('#profile-apply').count(), 0);

      await page.check('input[value="en-parish"]');
      await page.click('#profile-apply');
      await page.waitForFunction(() => document.getElementById('profile-change')?.textContent?.includes('Profile changed.'));
      assert.match(await page.textContent('.settings-now') ?? '', /English parish registers.*chosen here/);
    } finally {
      await page.request.put(app.url + '/api/profile', { data: { id: 'es-parish' } });
    }
  });

  test('Settings holds the folder, the backups, the export and the choices of this browser', async () => {
    await go('#/settings');
    await page.waitForSelector('#backup-now');
    // What used to be on Home.
    assert.equal(await page.locator('#folder-panel .gramps-panel').count(), 1);
    assert.equal(await page.locator('#export-panel').count(), 1);
    await go('#/home');
    await page.waitForSelector('.figures');
    assert.equal(await page.locator('#folder-panel').count(), 0);
    assert.equal(await page.locator('#export-panel').count(), 0);

    await go('#/settings');
    await page.waitForSelector('#backup-now');
    // A copy now, and the setting of how many are kept.
    await page.click('#backup-now');
    await page.waitForFunction(() => document.getElementById('backup-panel')?.textContent?.includes('Copy made.'));
    assert.match(await page.textContent('#backup-panel') ?? '', /The latest copy:/);
    await page.selectOption('#backup-keep', '3');
    await page.waitForFunction(() => document.getElementById('backup-panel')?.textContent?.includes('Saved.'));
    assert.equal(await page.inputValue('#backup-keep'), '3');

    // The choices of this browser.
    await page.selectOption('#pref-date-order', 'MDY');
    assert.match(await page.textContent('#pref-date-example') ?? '', /10\/11\/1876/);
    await page.selectOption('#pref-citation-style', 'text');
    await page.selectOption('#pref-citation-date', 'today');
    await page.reload();
    await page.waitForSelector('#pref-date-order');
    assert.equal(await page.inputValue('#pref-date-order'), 'MDY');
    assert.equal(await page.inputValue('#pref-citation-style'), 'text');
    assert.equal(await page.inputValue('#pref-citation-date'), 'today');
    await page.evaluate(() => {
      localStorage.removeItem('regesta.dateOrder');
      localStorage.removeItem('regesta.citationStyle');
      localStorage.removeItem('regesta.citationDate');
    });
  });

  test('a role that is refused says why, and the one it had comes back', async () => {
    const doc = app.db.prepare("SELECT id FROM document WHERE name LIKE '%ANA GIL%'").get() as { id: number };
    app.db.prepare('INSERT INTO entry (document_id, crop_x, crop_y, crop_w, crop_h) VALUES (?, 0.1, 0.2, 0.5, 0.3)').run(doc.id);
    app.db.prepare("INSERT INTO person (name, match_key) VALUES ('Eva Lara', 'EVA LARA')").run();
    app.db.prepare(`INSERT INTO link (person_id, entry_id, role)
      SELECT p.id, e.id, r.role FROM person p, entry e, (SELECT 'father' AS role UNION ALL SELECT 'witness') r
      WHERE p.name = 'Eva Lara' AND e.document_id = ${doc.id}`).run();
    try {
      await openDocument('ANA GIL');
      await page.click('.crop-name');
      const role = page.locator('#entry-people [data-link-field="role"]').nth(1);
      const before = await role.inputValue();
      const other = before === 'witness' ? 'father' : 'witness';

      await role.selectOption(other);
      await page.waitForSelector('#link-hint.error');
      assert.match(await page.textContent('#link-hint') ?? '', /already has that role/);
      assert.equal(await role.inputValue(), before);
      // The browser notes down any answer that is a refusal; this one is wanted.
      assert.deepEqual(app.troubles().filter((t) => !/status of 409/.test(t)), []);

      await role.selectOption('mother');
      await page.waitForSelector('#link-hint:not(.error)');
      assert.equal(await role.inputValue(), 'mother');
    } finally {
      app.db.prepare('DELETE FROM link WHERE entry_id IN (SELECT id FROM entry WHERE document_id = ?)').run(doc.id);
      app.db.prepare('DELETE FROM entry WHERE document_id = ?').run(doc.id);
      app.db.prepare("DELETE FROM person WHERE name = 'Eva Lara'").run();
    }
  });

  test('a single group of duplicates is told in the singular', async () => {
    const [a, b] = app.db.prepare('SELECT id, hash FROM document ORDER BY id LIMIT 2').all() as Array<{ id: number; hash: string }>;
    app.db.prepare('UPDATE document SET hash = ? WHERE id = ?').run(a!.hash, b!.id);
    try {
      await go('#/duplicates');
      await page.waitForSelector('.dup-group');
      assert.equal(await page.textContent('.search-summary'), '1 group of files with identical content.');
    } finally {
      app.db.prepare('UPDATE document SET hash = ? WHERE id = ?').run(b!.hash, b!.id);
    }
  });

  test('the record can be cited, in either format', async () => {
    await openDocument('ANA GIL');
    assert.equal(await page.isHidden('#record-cite-panel'), true);

    await page.click('#record-cite');
    await page.waitForSelector('#cite-text');
    const gramps = await page.inputValue('#cite-text');
    assert.match(gramps, /Accessed \d+ \w+ \d{4}\./);
    assert.match(gramps, /Ana Gil/);

    await page.selectOption('#cite-style', 'text');
    assert.match(await page.inputValue('#cite-text'), /^«.*Ana Gil.*»|: «.*Ana Gil/);
    assert.equal(await page.locator('[data-copy="source"]').count(), 0);

    await page.click('#record-cite');
    assert.equal(await page.isHidden('#record-cite-panel'), true);
  });

  test('in a demo archive Home says that everything is made up', async () => {
    app.db.prepare("INSERT INTO setting (key, value) VALUES ('demo', '1')").run();
    try {
      await go('#/home');
      await page.waitForSelector('.demo-notice');
      assert.match(await page.textContent('.demo-notice') ?? '', /demo archive/);
      await page.click('.demo-notice [data-tour-start]');
      await page.waitForSelector('.tour-layer');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.tour-layer').count(), 0);
    } finally {
      app.db.prepare("DELETE FROM setting WHERE key = 'demo'").run();
    }
  });

  test('empty units with no description are removed in one go from the scheme', async () => {
    app.db.exec(
      "UPDATE document SET unit_id = (SELECT id FROM unit WHERE title = 'Juzgado') WHERE path LIKE 'Juzgado%'",
    );
    const ghost = Number(
      app.db.prepare("INSERT INTO unit (level, title) VALUES ('fonds', 'Ghost folder')").run().lastInsertRowid,
    );
    const ghostChild = Number(
      app.db
        .prepare("INSERT INTO unit (parent_id, level, title) VALUES (?, 'series', 'Ghost child')")
        .run(ghost).lastInsertRowid,
    );
    const described = Number(
      app.db
        .prepare("INSERT INTO unit (level, title, notes) VALUES ('fonds', 'Planned fonds', 'To scan')")
        .run().lastInsertRowid,
    );
    try {
      await go('#/classification');
      await page.waitForSelector('#scheme-clean-empty:not([hidden])');
      assert.equal(await page.textContent('#scheme-clean-empty'), 'Delete 2 empty units');
      assert.equal(await page.locator('#br-body [data-unit-exp]:has-text("Ghost folder")').count(), 1);

      page.removeAllListeners('dialog');
      page.once('dialog', (d) => void d.accept());
      await page.click('#scheme-clean-empty');
      await page.waitForSelector('#scheme-clean-empty', { state: 'hidden' });
      assert.equal(await page.locator('#scheme-tree .node:has-text("Ghost folder")').count(), 0);
      assert.equal(await page.locator('#scheme-tree .node:has-text("Planned fonds")').count(), 1);
      await page.waitForFunction(
        () => !document.getElementById('br-body')?.textContent?.includes('Ghost folder'),
      );
    } finally {
      app.db.prepare('DELETE FROM unit WHERE id = ?').run(ghostChild);
      app.db.prepare('DELETE FROM unit WHERE id IN (?, ?)').run(ghost, described);
    }
  });
});

test('on a phone, the button that closes a document covers no other', async () => {
  const context = await app.page.context().browser()!.newContext({
    viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true, locale: 'en-US',
  });
  try {
    const page = await context.newPage();
    const { id } = app.db.prepare("SELECT id FROM document WHERE extension = '.pdf'").get() as { id: number };
    await page.goto(`${app.url}#/search?doc=${id}`);
    await page.waitForSelector('#viewer-close');
    for (const [width, height] of [[390, 700], [520, 700], [750, 340]] as const) {
      await page.setViewportSize({ width, height });
      const under = await page.evaluate(() => {
        const close = document.getElementById('viewer-close')!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>('.viewer-actions > :not(#viewer-close)')]
          .filter((el) => el.offsetHeight > 0 && el.getBoundingClientRect().top < close.bottom)
          .map((el) => el.id);
      });
      assert.deepEqual(under, [], `at ${width} px`);
      // What is opened from the bar starts under it.
      await page.locator('#viewer-find').tap();
      assert.ok(await page.evaluate(() => {
        const [bar, finder] = ['.viewer-bar', '#doc-finder'].map((q) => document.querySelector(q)!.getBoundingClientRect());
        return finder!.height > 0 && finder!.top >= bar!.bottom;
      }), `the finder at ${width} px`);
      await page.keyboard.press('Escape');
    }
  } finally {
    await context.close();
  }
});
