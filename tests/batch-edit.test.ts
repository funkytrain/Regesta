import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';

/**
 * Batch editing of the documents selected in the grid: only what is sent is
 * written, differing values are reported as such, and what makes a document
 * itself (title, notes) cannot be written in bulk.
 */

let app: FastifyInstance;
let bd: DatabaseSync;
let ids: number[];

before(async () => {
  bd = new DatabaseSync(':memory:');
  bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  const insert = bd.prepare(
    'INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, ?, ?, 1)',
  );
  ids = [1, 2, 3].map((n) =>
    Number(insert.run(`padro/${n}.pdf`, `${n}.pdf`, 10, `h${n}`).lastInsertRowid),
  );
  app = Fastify({ logger: false });
  registerApi(app, { db: bd, thumbnailDir: '/tmp/no-usado', gramps: null });
  await app.ready();
});

after(async () => {
  await app.close();
  bd.close();
});

async function call(method: string, url: string, body?: unknown) {
  const r = await app.inject({ method: method as any, url, payload: body as any });
  return { code: r.statusCode, data: r.body ? JSON.parse(r.body) : null };
}

describe('batch editing', () => {
  test('writes only the fields sent and leaves the rest of each document alone', async () => {
    await call('PUT', `/api/description/${ids[0]}`, { title: 'Carrer A', notes: 'una nota', place: 'Reus' });
    await call('PUT', `/api/description/${ids[1]}`, { title: 'Carrer B' });

    const r = await call('POST', '/api/batch/describe', {
      documents: ids,
      fields: { place: 'Mataró', record_type: 'census', title: 'NO', notes: 'NO' },
    });
    assert.equal(r.code, 200);
    assert.equal(r.data.affected, 3);

    const rows = ids.map(
      (id) => bd.prepare('SELECT * FROM description WHERE document_id = ?').get(id) as any,
    );
    assert.deepEqual(rows.map((x) => x.place), ['Mataró', 'Mataró', 'Mataró']);
    assert.deepEqual(rows.map((x) => x.record_type), ['census', 'census', 'census']);
    // Individual fields are untouched, and cannot be written in bulk.
    assert.deepEqual(rows.map((x) => x.title), ['Carrer A', 'Carrer B', null]);
    assert.equal(rows[0].notes, 'una nota');
  });

  test('rejects an empty batch or one with nothing writable', async () => {
    assert.equal((await call('POST', '/api/batch/describe', { documents: [], fields: { place: 'X' } })).code, 400);
    assert.equal((await call('POST', '/api/batch/describe', { documents: ids, fields: { title: 'X' } })).code, 400);
  });

  test('reports a shared value, a mixed one, and partial tags', async () => {
    await call('PUT', `/api/description/${ids[2]}`, { date: '1857' });
    await call('PUT', `/api/description/${ids[0]}`, { date: '1857' });
    const t1 = (await call('POST', '/api/tags', { name: 'Padró' })).data.id;
    const t2 = (await call('POST', '/api/tags', { name: 'Revisat' })).data.id;
    await call('POST', '/api/tag', { documents: ids, tag: t1 });
    await call('POST', '/api/tag', { documents: [ids[0]], tag: t2 });

    const { data } = await call('POST', '/api/batch/state', { documents: ids });
    assert.equal(data.count, 3);
    assert.deepEqual(data.fields.place, { same: true, value: 'Mataró' });
    assert.equal(data.fields.date.same, false, 'filled on two, empty on one');

    const n = (id: number) => data.tags.find((t: any) => t.id === id)?.n;
    assert.equal(n(t1), 3);
    assert.equal(n(t2), 1);

    // Adding one tag in bulk keeps the others where they were.
    const t3 = (await call('POST', '/api/tags', { name: 'Nou' })).data.id;
    await call('POST', '/api/tag', { documents: ids, tag: t3 });
    const after = (await call('POST', '/api/batch/state', { documents: ids })).data;
    assert.equal(after.tags.find((t: any) => t.id === t2).n, 1);
  });
});
