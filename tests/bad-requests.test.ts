import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, type DB } from '../src/server/db.ts';

/** What is asked for wrongly is said to be wrong, instead of failing as if the server were broken. */

let dir: string;
let db: DB;
let app: FastifyInstance;
let writes: Array<{ method: 'POST' | 'PUT'; url: string }>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-bad-'));
  db = openDb(join(dir, 'regesta.db'));
  db.exec(`
    INSERT INTO document (id, path, name, extension, bytes, hash) VALUES (1, 'a.pdf', 'a.pdf', '.pdf', 1, 'h');
    INSERT INTO entry (id, document_id) VALUES (1, 1);
    INSERT INTO person (id, name, match_key) VALUES (1, 'ANA GIL', 'ANA GIL');
    INSERT INTO link (id, person_id, entry_id, role) VALUES (1, 1, 1, 'father'), (2, 1, 1, 'witness');
    INSERT INTO place (id, name, match_key) VALUES (1, 'A', 'A'), (2, 'B', 'B');
    INSERT INTO tag (id, name) VALUES (1, 'Seen');
    INSERT INTO unit (id, level, title) VALUES (1, 'fonds', 'F');
    INSERT INTO provenance (id, name) VALUES (1, 'P'), (2, 'Q')`);
  writes = [];
  app = Fastify({ logger: false });
  app.addHook('onRoute', (r) => {
    if (r.method === 'POST' || r.method === 'PUT') writes.push({ method: r.method, url: r.url });
  });
  registerApi(app, { db, thumbnailDir: join(dir, 't'), gramps: null });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const put = (url: string, payload: object) => app.inject({ method: 'PUT', url, payload });
const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });

describe('a wrong request', () => {
  test('a role the person already has in the entry is refused, and nothing changes', async () => {
    const r = await put('/api/link/2', { role: 'father' });
    assert.equal(r.statusCode, 409);
    assert.match(r.json().error, /already has that role/);
    assert.equal(db.prepare('SELECT role FROM link WHERE id = 2').get()!.role, 'witness');

    assert.equal((await put('/api/link/2', { role: 'witness' })).statusCode, 200, 'its own role is not a clash');
    assert.equal((await put('/api/link/2', { role: 'mother' })).statusCode, 200);
  });

  test('something that no longer exists is said not to', async () => {
    for (const payload of [{ documents: [1], tag: 99, apply: true }, { documents: [99], tag: 1, apply: true }]) {
      const r = await post('/api/tag', payload);
      assert.equal(r.statusCode, 404, r.body);
      assert.match(r.json().error, /no longer exists/);
    }
  });

  test('a good request goes on as before', async () => {
    assert.equal((await post('/api/tag', { documents: [1], tag: 1, apply: true })).statusCode, 200);
    assert.equal((await post('/api/classification/assign', { documents: [1], unit: null })).statusCode, 200);
    assert.equal((await put('/api/entry/1', { date: '1802', place: 'Valverde', folio: null })).statusCode, 200);
    assert.equal((await post('/api/entries/1', { crop: { x: 0, y: 0, w: 1, h: 1 } })).statusCode, 200);
    assert.equal((await put('/api/description/1', { title: 'T', date: '' })).statusCode, 200);
    assert.equal((await post('/api/places', { name: 'C' })).statusCode, 200);
  });

  test('what is not JSON keeps its own answer', async () => {
    const r = await app.inject({
      method: 'POST', url: '/api/tags', payload: '{', headers: { 'content-type': 'application/json' },
    });
    assert.equal(r.statusCode, 400);
  });

  test('no kind of nonsense breaks any of the routes that write', async () => {
    const good: Record<string, unknown> = {
      documents: [1], fields: { place: 'x' }, role: 'mother', certainty: 'certain', name: 'X', title: 'T',
      level: 'series', tag: 1, from: [1], into: 2, names: ['A'], date: '1800', apply: true, unit: 1,
      provenance: 1, document: 1, gramps_id: 'I1', gramps_ids: ['I1'], record_type: 'baptism', batch: 'b',
      notes: 'n', color: '#fff', crop: { x: 0, y: 0, w: 1, h: 1 }, links: [{ document: 1, name: 'X' }], folders: [],
      parent_id: null, folio: '1', place: 'p', abstract: 'a', image: 'x', id: 'es-parish', path: '/nowhere',
    };
    const nonsense = [{}, { a: {} }, [], [{}], [null], [[1]], 'x', '', 5, 99999, [99999], true, null];
    const bodies: unknown[] = ['text', 5, [], [1], null, {}, good];
    for (const key of Object.keys(good)) for (const v of nonsense) bodies.push({ ...good, [key]: v });

    const broken = new Set<string>();
    for (const { method, url } of writes) {
      // These depend on the disk or on what is being shown, and take no data.
      if (/backups|watch|\/export|\/folder$/.test(url)) continue;
      for (const body of bodies) {
        const r = await app.inject({
          method, url: url.replace(':id', '1'), payload: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
        });
        // 503 says, rightly, that there is no Gramps tree.
        if (r.statusCode >= 500 && r.statusCode !== 503) broken.add(`${method} ${url}: ${r.body.slice(0, 120)}`);
      }
    }
    assert.deepEqual([...broken], []);
  });
});
