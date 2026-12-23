import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { inTransaction, openDb, type DB } from '../src/server/db.ts';

/** SQLite takes no more than 32,766 values in one statement, and an archive may hold more documents. */

const MANY = 33_000;
let dir: string;
let db: DB;
let app: FastifyInstance;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-large-'));
  db = openDb(join(dir, 'regesta.db'));
  inTransaction(db, () => {
    const add = db.prepare("INSERT INTO document (id, path, name, bytes, hash) VALUES (?, ?, ?, 1, ?)");
    for (let i = 1; i <= MANY; i++) add.run(i, `${i}.jpg`, `${i}.jpg`, `h${i}`);
    db.exec(`INSERT INTO tag (id, name) VALUES (1, 'Seen'); INSERT INTO document_tag (document_id, tag_id) VALUES (${MANY}, 1);
             INSERT INTO person (id, name, match_key) VALUES (1, 'ANA GIL', 'ANA GIL');
             INSERT INTO document_person (document_id, person_id) VALUES (${MANY}, 1)`);
  });
  app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  registerApi(app, { db, thumbnailDir: dir, gramps: null });
  await app.ready();
});

after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const documents = Array.from({ length: MANY }, (_, i) => i + 1);

test('all the documents can be listed at once, with their tags and their people', async () => {
  const r = await app.inject('/api/search?perPage=50000');
  assert.equal(r.statusCode, 200, r.body.slice(0, 200));
  const { results } = r.json() as { results: Array<{ id: number; tags: unknown[]; linked: unknown[] }> };
  assert.equal(results.length, MANY);
  const last = results.find((d) => d.id === MANY)!;
  assert.deepEqual([last.tags.length, last.linked.length], [1, 1]);
});

test('and edited at once', async () => {
  const state = await app.inject({ method: 'POST', url: '/api/batch/state', payload: { documents } });
  assert.equal(state.statusCode, 200, state.body.slice(0, 200));
  assert.equal(state.json().count, MANY);
  assert.deepEqual(state.json().tags, [{ id: 1, n: 1 }]);

  const saved = await app.inject({
    method: 'POST', url: '/api/batch/describe', payload: { documents, fields: { place: 'Valverde' } },
  });
  assert.equal(saved.statusCode, 200, saved.body.slice(0, 200));
  assert.equal(saved.json().affected, MANY);
});
