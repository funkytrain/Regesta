import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDb, type DB } from '../src/server/db.ts';
import { indexDocument } from '../src/server/search-index.ts';
import { registerApi } from '../src/server/api.ts';

/** What finds what: words in any order, spellings, quotes and transcriptions. */

let dir: string;
let db: DB;
let app: FastifyInstance;

const get = async (url: string) => JSON.parse((await app.inject({ method: 'GET', url })).body);
const find = async (q: string): Promise<string[]> =>
  (await get(`/api/search?q=${encodeURIComponent(q)}`)).results.map((d: { name: string }) => d.name).sort();

function add(name: string, contents?: string): number {
  const id = Number(
    db.prepare('INSERT INTO document (path, name, bytes, hash) VALUES (?, ?, 1, ?)').run(name, name, name)
      .lastInsertRowid,
  );
  indexDocument(db, id);
  if (contents) {
    db.prepare('INSERT INTO document_search (text, document_id) VALUES (?, ?)').run(contents, id);
  }
  return id;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-words-'));
  db = openDb(join(dir, 'regesta.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: dir, gramps: null });
  await app.ready();

  add('baptism.jpg');
  add('BAUTISMO MARIA ANTONIA GARCIA 1802.jpg');
  add('together.pdf', 'compareció María Antonia García, vecina de esta villa, ante mi dicho escribano');
  add('apart.pdf', `María López compró una casa. ${'lorem ipsum '.repeat(50)} García vendió otra.`);
  add('modern.pdf', 'Isabel Jimeno, viuda');
  const id = add('spelling.jpg');
  db.prepare("INSERT INTO description (document_id, people) VALUES (?, 'Ysabel Ximenez')").run(id);
  indexDocument(db, id);
});

after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('searching for several words', () => {
  test('finds them with others in between, in any order', async () => {
    const both = ['BAUTISMO MARIA ANTONIA GARCIA 1802.jpg', 'together.pdf'];
    assert.deepEqual(await find('María García'), both);
    assert.deepEqual(await find('garcía maría'), both);
    assert.deepEqual(await find('maria AND garcia'), both, 'as the Spanish manual has it');
  });

  test('not scattered about a long document', async () => {
    assert.ok(!(await find('María García')).includes('apart.pdf'));
    assert.deepEqual(await find('lópez'), ['apart.pdf']);
  });

  test('all of them have to be there', async () => {
    assert.deepEqual(await find('María Fernández'), []);
    assert.deepEqual(await find('maria 1802'), ['BAUTISMO MARIA ANTONIA GARCIA 1802.jpg']);
  });

  test('each in any of its spellings', async () => {
    assert.deepEqual(await find('isabel jimenez'), ['spelling.jpg']);
    assert.deepEqual(await find('Ysabel Jimenez'), ['spelling.jpg']);
    assert.deepEqual(await find('ysabel jimeno'), ['modern.pdf'], 'inside the documents too');
  });

  test('only the last may be half typed', async () => {
    assert.deepEqual(await find('ysabel xim'), ['modern.pdf', 'spelling.jpg']);
    assert.deepEqual(await find('ysab'), ['modern.pdf', 'spelling.jpg']);
    assert.deepEqual(await find('ysab ximenez'), []);
  });
});

describe('quotes and odd characters', () => {
  test('text in quotes is searched as it is', async () => {
    assert.deepEqual(await find('"ante mi dicho"'), ['together.pdf']);
    assert.deepEqual(await find('"mi ante dicho"'), []);
    assert.deepEqual(await find('"María García"'), []);
    assert.deepEqual(await find('escribano "vecina de esta"'), ['together.pdf']);
  });

  test('nothing typed can break the search', async () => {
    for (const q of ['"', '""', '-', '* OR', 'NEAR(', 'title:x', "o'brien", 'a"b', '(', 'AND', '^x', '{a}:b']) {
      const r = await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent(q)}` });
      assert.equal(r.statusCode, 200, q);
    }
    assert.deepEqual(await find('-'), []);
    // Too many spellings to try them all combined.
    assert.deepEqual(await find('ysabel '.repeat(12)), ['modern.pdf', 'spelling.jpg']);
  });
});

describe('what was transcribed in an entry', () => {
  test('is found from the moment it is written until it is deleted', async () => {
    const id = add('folio.jpg');
    const entry = JSON.parse(
      (await app.inject({ method: 'POST', url: `/api/entries/${id}`, payload: {} })).body,
    ) as { id: number };
    await app.inject({
      method: 'PUT',
      url: `/api/entry/${entry.id}`,
      payload: { transcription: 'bauticé a Ysabel, hija de Gaspar Molina', place: 'Ayora' },
    });
    assert.deepEqual(await find('gaspar molina'), ['folio.jpg']);
    assert.deepEqual(await find('isabel molina'), ['folio.jpg']);
    assert.deepEqual(await find('ayora'), ['folio.jpg']);
    assert.deepEqual(await find('folio'), ['folio.jpg'], 'and still by its name');

    const place = (db.prepare('SELECT id FROM place').get() as { id: number }).id;
    await app.inject({ method: 'PUT', url: `/api/place/${place}`, payload: { name: 'Jarafuel' } });
    assert.deepEqual(await find('jarafuel'), ['folio.jpg']);
    assert.deepEqual(await find('ayora'), []);

    await app.inject({ method: 'DELETE', url: `/api/entry/${entry.id}` });
    assert.deepEqual(await find('gaspar molina'), []);
    assert.deepEqual(await find('folio'), ['folio.jpg']);
  });
});

describe('filters combined', () => {
  test('narrow the list, and say what they are called', async () => {
    const [a, b, c] = ['f1.jpg', 'f2.jpg', 'f3.jpg'].map((n) => add(n));
    const unit = Number(
      db.prepare("INSERT INTO unit (level, title) VALUES ('fonds', 'Parish')").run().lastInsertRowid,
    );
    const tag = Number(db.prepare("INSERT INTO tag (name) VALUES ('mother')").run().lastInsertRowid);
    for (const [id, date] of [[a, '1750'], [b, '1760'], [c, '9999']] as const) {
      await app.inject({ method: 'PUT', url: `/api/description/${id}`, payload: { date, record_type: 'baptism' } });
    }
    await app.inject({ method: 'POST', url: '/api/classification/assign', payload: { documents: [a, b], unit } });
    await app.inject({ method: 'POST', url: '/api/tag', payload: { documents: [a, c], tag, apply: true } });

    const ids = async (query: string) =>
      (await get(`/api/search?${query}`)).results.map((d: { id: number }) => d.id);
    assert.deepEqual(await ids(`type=baptism&unit=${unit}`), [a, b]);
    assert.deepEqual(await ids(`type=baptism&unit=${unit}&tag=${tag}`), [a]);
    assert.deepEqual(await ids(`unit=${unit}&from=1755`), [b]);
    assert.deepEqual(await ids(`unit=${unit}&to=1755`), [a]);
    assert.deepEqual(await ids('from=1755'), [b], 'a year that is no date is in no period');
    assert.deepEqual(await ids(`unit=${unit}&from=nonsense`), [a, b]);

    const { names } = await get(`/api/search?unit=${unit}&tag=${tag},999`);
    assert.deepEqual(names, {
      unit: 'Parish',
      person: null,
      tags: [{ id: String(tag), name: 'mother' }, { id: '999', name: null }],
    });
  });
});

describe('what selected documents have in common', () => {
  test('includes their place in the scheme and their provenance', async () => {
    const [a, b] = ['b1.jpg', 'b2.jpg'].map((n) => add(n));
    const unit = Number(
      db.prepare("INSERT INTO unit (level, title) VALUES ('fonds', 'Court')").run().lastInsertRowid,
    );
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
    const provenance = JSON.parse((await post('/api/provenances', { name: 'Visit' })).body).id;
    await post('/api/classification/assign', { documents: [a, b], unit });
    await post('/api/provenances/assign', { documents: [a], provenance });

    const { fields } = JSON.parse((await post('/api/batch/state', { documents: [a, b] })).body);
    assert.deepEqual(fields.unit_id, { same: true, value: unit });
    assert.deepEqual(fields.provenance_id, { same: false, value: null });

    // They are written through their own routes, never as a description.
    const r = await post('/api/batch/describe', { documents: [a], fields: { unit_id: 1 } });
    assert.equal(r.statusCode, 400);
    const missing = await post('/api/provenances/assign', { documents: [a], provenance: 999 });
    assert.equal(missing.statusCode, 400);
  });
});

describe('wildcards and operators', () => {
  before(() => {
    add('BAUTISMO PEDRO OLAIZABAL 1700.jpg');
    add('olazabal.pdf', 'Juan de Olazabal, vecino del lugar');
    add('BAUTISMO ANA GONZALES 1701.jpg');
    add('MATRIMONIO PEDRO GONZALEZ 1730.jpg');
    add('PADRON VILLAVIEJA 1750.jpg');
    add('CENSO VILLAVIEJA 1760.jpg');
  });

  test('% stands for any letters, none included, in names and inside documents', async () => {
    assert.deepEqual(await find('OLA%ZABAL'), ['BAUTISMO PEDRO OLAIZABAL 1700.jpg', 'olazabal.pdf']);
    assert.deepEqual(await find('ola*zabal'), ['BAUTISMO PEDRO OLAIZABAL 1700.jpg', 'olazabal.pdf'], '* too');
    assert.deepEqual(await find('%izabal'), ['BAUTISMO PEDRO OLAIZABAL 1700.jpg'], 'at the start');
  });

  test('? stands for exactly one letter', async () => {
    assert.deepEqual(await find('GONZAL?Z'), ['MATRIMONIO PEDRO GONZALEZ 1730.jpg']);
    assert.deepEqual(await find('gonzale_'), ['BAUTISMO ANA GONZALES 1701.jpg', 'MATRIMONIO PEDRO GONZALEZ 1730.jpg']);
    assert.deepEqual(await find('gonza?'), []);
  });

  test('with other words, all are still required', async () => {
    assert.deepEqual(await find('pedro ola%bal'), ['BAUTISMO PEDRO OLAIZABAL 1700.jpg']);
    assert.deepEqual(await find('juan ola%bal'), ['olazabal.pdf']);
  });

  test('a pattern nothing fits finds nothing', async () => {
    assert.deepEqual(await find('x%q%w'), []);
    assert.deepEqual(await find('pedro x%q%w'), []);
  });

  test('says which words a pattern stood for', async () => {
    const r = await get(`/api/search?q=${encodeURIComponent('OLA%ZABAL')}`);
    assert.equal(r.expanded.length, 1);
    assert.equal(r.expanded[0].pattern, 'OLA%ZABAL');
    assert.deepEqual([...r.expanded[0].words].sort(), ['olaizabal', 'olazabal']);
    assert.equal(r.expanded[0].more, false);
  });

  test('-word leaves out what has it, wherever it is', async () => {
    assert.deepEqual(await find('pedro -matrimonio'), ['BAUTISMO PEDRO OLAIZABAL 1700.jpg']);
    assert.deepEqual(await find('ola%bal -vecino'), ['BAUTISMO PEDRO OLAIZABAL 1700.jpg'], 'inside the document');
    assert.deepEqual(await find('gonzal% -"ana gonzales"'), ['MATRIMONIO PEDRO GONZALEZ 1730.jpg'], 'a phrase');
  });

  test('O, OR or | between two words is enough with either', async () => {
    const both = ['CENSO VILLAVIEJA 1760.jpg', 'PADRON VILLAVIEJA 1750.jpg'];
    assert.deepEqual(await find('padron o censo'), both);
    assert.deepEqual(await find('PADRON OR CENSO'), both);
    assert.deepEqual(await find('padron|censo villavieja'), both);
    assert.deepEqual(await find('padron | censo 1750'), ['PADRON VILLAVIEJA 1750.jpg']);
  });
});
