import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { startApp, type App } from './app.ts';

let app: App;
let page: Page;

before(async () => {
  app = await startApp();
  page = app.page;
  await page.goto(app.url);
  await page.evaluate(() => localStorage.setItem('regesta.language', 'es'));
});
after(() => app?.close());
afterEach(() => assert.deepEqual(app.troubles(), []));

const go = async (hash: string) => {
  await page.goto('about:blank');
  await page.goto(app.url + hash);
};
const shown = async () => {
  await page.waitForFunction(() => {
    const text = document.getElementById('main')!.textContent!.trim();
    return text !== '' && !/^⟦?(Loading|Searching|Cargando|Buscando|Cruzando|Crossing)/.test(text);
  });
  await page.waitForLoadState('networkidle');
};
/** What comes from the archive itself, and what is the same in every language. */
const NOT_SAID =
  /Juzgado|Parroquia|Varios|ANA GIL|JUAN MOLINA|ROSA PEREZ|LUIS GARCIA|INES SOTO|PEDRO RUIZ|Gaspar|plano|carta|libro|pagina|Ayora|Ybi|Ibi|pendiente|regesta-ui-|^(PDF|TXT|HTML)$|^[\d.,]+ kB|^\/ Language$/;
const SCREENS = ['home', 'search', 'classification', 'review', 'people', 'places', 'gaps', 'duplicates'];

/**
 * In a made-up language where everything said is in brackets, whatever is
 * not in brackets was forgotten.
 */
describe('every text can be translated', () => {
  before(async () => {
    await page.route('**/lang/es.js', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: 'export default new Proxy({}, { get: (_, text) => `⟦${String(text)}⟧` });',
      }));
    const ids = app.db.prepare('SELECT id FROM document ORDER BY id').all() as Array<{ id: number }>;
    for (const [i, place] of ['Ayora', 'Ayora', 'Ybi', 'Ibi'].entries()) {
      app.db
        .prepare('INSERT INTO description (document_id, place) VALUES (?, ?)')
        .run(ids[i]!.id, place);
    }
    app.db.exec("INSERT INTO tag (name) VALUES ('pendiente'); INSERT INTO provenance (name) VALUES ('visita')");
  });
  after(() => page.unroute('**/lang/es.js'));

  /** The texts on sight that are not in brackets. */
  const forgotten = () =>
    page.evaluate(() => {
      const out = new Set<string>();
      const all = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let inside = 0;
      while (all.nextNode()) {
        const node = all.currentNode;
        if (node instanceof Element) {
          if (!node.checkVisibility()) continue;
          for (const name of ['title', 'placeholder', 'aria-label']) {
            const value = node.getAttribute(name);
            if (value && /\p{L}{2}/u.test(value) && !value.includes('⟦')) out.add(`${name}=${value}`);
          }
          continue;
        }
        if (!node.parentElement!.checkVisibility() || node.parentElement!.closest('script, style')) continue;
        let bare = '';
        for (const c of node.textContent!) {
          if (c === '⟦') inside++;
          else if (c === '⟧') inside--;
          else if (!inside) bare += c;
        }
        if (/\p{L}{2}/u.test(bare)) out.add(bare.trim().replace(/\s+/g, ' '));
      }
      return [...out];
    }).then((found) => found.filter((text) => !NOT_SAID.test(text)));

  for (const screen of SCREENS) {
    test(`on the ${screen} screen`, async () => {
      await go(`#/${screen}`);
      await shown();
      assert.deepEqual(await forgotten(), []);
    });
  }
  for (const name of ['ANA GIL', 'libro', 'carta', 'plano', 'pagina']) {
    test(`on ${name}`, async () => {
      await go('#/search');
      await page.click(`.doc:has-text("${name}")`);
      await page.waitForSelector('#record-read');
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await forgotten(), []);
    });
  }
  for (const tab of ['folders', 'record-types', 'places', 'people', 'tags']) {
    test(`on the ${tab} of the browser`, async () => {
      await go('#/search');
      await page.click(`[data-tree="${tab}"]`);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await forgotten(), []);
    });
  }
  test('editing several', async () => {
    await go('#/search');
    await page.click('.doc-select >> nth=0');
    await page.click('.doc-select >> nth=1');
    await page.click('[data-batch="edit"]');
    await page.waitForSelector('[data-batch-field]');
    assert.deepEqual(await forgotten(), []);
  });
});

describe('in Spanish', () => {
  for (const screen of SCREENS) {
    test(`the ${screen} screen opens`, async () => {
      await go(`#/${screen}`);
      await shown();
      assert.equal(await page.getAttribute('html', 'lang'), 'es');
    });
  }

  test('what it says is in Spanish', async () => {
    await go('#/home');
    await shown();
    assert.equal(await page.textContent('#main h1'), 'Tu archivo');
    assert.equal(await page.getAttribute('#q', 'placeholder'), 'Busca en los nombres y dentro de los documentos…');
  });

  test('so is what the server says', async () => {
    await go('#/home');
    await shown();
    const said = await page.evaluate(async () => {
      const { fetchJson } = await import('/common.js' as string);
      return fetchJson('/api/document/999999').catch((e: Error) => e.message);
    });
    assert.equal(said, 'No existe ese documento');
    app.troubles();
  });
});

describe('the language', () => {
  test('is the one the browser asks for, until another is chosen', async () => {
    const other = await page.context().browser()!.newPage({ locale: 'es-ES' });
    await other.goto(`${app.url}#/home`);
    await other.waitForSelector('h1:text-is("Tu archivo")');
    await other.selectOption('#sel-language', 'en');
    await other.waitForSelector('h1:text-is("Your archive")');
    await other.reload();
    await other.waitForSelector('h1:text-is("Your archive")');
    assert.equal(await other.getAttribute('html', 'lang'), 'en');
    await other.close();
  });
});
