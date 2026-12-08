import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';

/**
 * A correction made by hand has to reach every place that classifies, dates
 * or sorts documents, not only the card in the grid.
 */

let app: FastifyInstance;
let bd: DatabaseSync;
let page: number;

const get = async (url: string) => JSON.parse((await app.inject({ method: 'GET', url })).body);

function withSuggestion(name: string, type: string, year: number, warnings: string[]): number {
  const id = Number(
    bd
      .prepare('INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, 100, ?, 1)')
      .run(`folder/${name}`, name, `h-${name}`).lastInsertRowid,
  );
  bd.prepare(
    'INSERT INTO suggestion (document_id, record_type, year, confidence, warnings) VALUES (?, ?, ?, 0.4, ?)',
  ).run(id, type, year, JSON.stringify(warnings));
  return id;
}

before(async () => {
  bd = new DatabaseSync(':memory:');
  bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db: bd, thumbnailDir: '/tmp/no-usado', gramps: null });
  await app.ready();

  withSuggestion('older.png', 'burial', 992, []);
  withSuggestion('newer.png', 'burial', 1700, []);
  // A page number read as the year, and no record type.
  page = withSuggestion('roll, p. 1039.png', 'unknown', 1039, [
    'unrecognised_type',
    'year_out_of_range',
    'no_name',
  ]);
});

after(async () => {
  await app.close();
  bd.close();
});

describe('a correction overrides what was read from the file name', () => {
  before(async () => {
    await app.inject({
      method: 'PUT',
      url: `/api/description/${page}`,
      payload: { record_type: 'census', date: '1915' },
    });
  });

  test('in the document record, warnings included', async () => {
    const d = await get(`/api/document/${page}`);
    assert.equal(d.record_type, 'census');
    assert.equal(d.year, 1915);
    assert.deepEqual(JSON.parse(d.warnings), ['no_name']);
  });

  test('in the record type tree', async () => {
    const tree = await get('/api/tree/record-types');
    assert.equal(tree.find((t: any) => t.type === 'unknown'), undefined);
    assert.deepEqual(tree.find((t: any) => t.type === 'census').centuries, [{ century: 1900, n: 1 }]);
  });

  test('in the filters', async () => {
    for (const q of ['type=census', 'century=1900', 'from=1900']) {
      const r = await get(`/api/search?${q}`);
      assert.deepEqual(r.results.map((d: any) => d.id), [page], q);
      assert.equal(r.total, 1, q);
    }
  });

  test('in the sort order', async () => {
    const r = await get('/api/search');
    assert.deepEqual(r.results.map((d: any) => d.year), [992, 1700, 1915]);
  });

  test('in the years covered on the home screen', async () => {
    const s = await get('/api/summary');
    assert.equal(s.range.last_year, 1915);
  });

  test('a date that ends in the year counts too', async () => {
    const id = withSuggestion('late.png', 'burial', 1039, []);
    await app.inject({
      method: 'PUT',
      url: `/api/description/${id}`,
      payload: { date: '14/05/1802' },
    });
    assert.equal((await get(`/api/document/${id}`)).year, 1802);
  });
});

describe('accepting a suggestion copies only real data', () => {
  test('neither "unclassified" nor an impossible year is written down', async () => {
    const id = withSuggestion('p. 1085.png', 'unknown', 1085, ['unrecognised_type']);
    await app.inject({ method: 'POST', url: '/api/review/accept', payload: { documents: [id] } });

    const d = await get(`/api/document/${id}`);
    assert.equal(d.description.record_type, null);
    assert.equal(d.description.date, null);
  });
});

describe('the "no readable date" branch of the record type tree', () => {
  test('lists the undated documents it counts, and only those', async () => {
    const undated = withSuggestion('lawsuit, p. 1200.png', 'lawsuit', 1200, []);
    withSuggestion('lawsuit 1750.png', 'lawsuit', 1750, []);

    const tree = await get('/api/tree/record-types');
    const branch = tree
      .find((t: any) => t.type === 'lawsuit')
      .centuries.find((c: any) => c.century === null);
    assert.equal(branch.n, 1);

    const r = await get('/api/search?type=lawsuit&century=none');
    assert.deepEqual(r.results.map((d: any) => d.id), [undated]);
    assert.equal(r.total, 1);
  });
});
