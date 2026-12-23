import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDb, writeSetting, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';
import { safeFileName } from '../src/server/export.ts';

/** Everything written in Regesta has to come out of it, and nothing on top of anything else. */

let dir: string;
let db: DB;
let app: FastifyInstance;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-export-'));
  db = openDb(join(dir, 'regesta.db'));
  writeSetting(db, 'db_path', join(dir, 'regesta.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: join(dir, 't'), gramps: null });
  await app.ready();
});

after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const send = async (method: 'POST' | 'PUT', url: string, payload: object) => {
  const r = await app.inject({ method, url, payload });
  assert.equal(r.statusCode, 200, `${method} ${url}: ${r.body}`);
  return r.json();
};
const csv = async (which: string) => (await app.inject(`/api/export/csv/${which}`)).body;
const addDocument = (path: string): number =>
  Number(
    db
      .prepare("INSERT INTO document (path, name, extension, bytes, hash) VALUES (?, ?, '.jpg', 1, ?)")
      .run(path, path.split('/').at(-1)!, path).lastInsertRowid,
  );

/** The columns of a table that are not the user's to write. */
const NOT_WRITTEN = new Set([
  'id', 'parent_id', 'document_id', 'provenance_id', 'gramps_id', 'match_key', 'position', 'folder',
  'created_at', 'updated_at',
]);
/** A different text for each column that can be written, so that it can be looked for. */
const filled = (table: string, fixed: Record<string, string> = {}): Record<string, string> =>
  Object.fromEntries(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .filter((c) => !NOT_WRITTEN.has(c.name))
      .map((c) => [c.name, fixed[c.name] ?? `${table} ${c.name} text`]),
  );
const missingFrom = (text: string, fields: Record<string, string>) =>
  Object.entries(fields).filter(([, v]) => !text.includes(v)).map(([k]) => k);

describe('the export', () => {
  test('carries every field of a unit', async () => {
    const fields = filled('unit', { level: 'fonds' });
    const { id } = await send('POST', '/api/unit', { title: 'x' });
    await send('PUT', `/api/unit/${id}`, fields);
    assert.deepEqual(missingFrom(await csv('classification'), fields), []);
  });

  test('carries every field of a description, a provenance and a place', async () => {
    const description = filled('description');
    await send('PUT', `/api/description/${addDocument('A/fields.jpg')}`, description);
    assert.deepEqual(missingFrom(await csv('documents'), description), []);

    const provenance = filled('provenance', { acquisition: 'donation' });
    await send('POST', '/api/provenances', provenance);
    assert.deepEqual(missingFrom(await csv('provenances'), provenance), []);

    const place = filled('place');
    await send('POST', '/api/places', place);
    assert.deepEqual(missingFrom(await csv('places'), place), []);
  });

  test('carries the tags no document has', async () => {
    const used = await send('POST', '/api/tags', { name: 'in use' });
    await send('POST', '/api/tags', { name: 'not in use' });
    await send('POST', '/api/tag', { documents: [addDocument('A/tagged.jpg')], tag: used.id });
    const lines = (await csv('tags')).split('\r\n');
    assert.ok(lines.some((l) => l.startsWith('in use;A/tagged.jpg;')));
    assert.ok(lines.includes('not in use;;;'));
  });

  test('writes one text for each document, however alike their paths', async () => {
    const long = `${'Archive of the parish of San Roque/'.repeat(8)}`;
    const paths = [`${long}one.jpg`, `${long}two.jpg`, 'B/a b.jpg', 'B/a_b.jpg', 'B/a-b.jpg', 'B/A b.jpg'];
    for (const [i, path] of paths.entries()) {
      await send('PUT', `/api/description/${addDocument(path)}`, { transcription: `transcription ${i}.` });
    }
    await send('POST', '/api/export', {});

    const folder = join(dir, 'exportacion', 'documents');
    const texts = readdirSync(folder).map((f) => readFileSync(join(folder, f), 'utf8'));
    for (const i of paths.keys()) {
      assert.equal(texts.filter((t) => t.includes(`transcription ${i}.`)).length, 1, paths[i]);
    }
  });

  test('gives them names any system takes', () => {
    const name = safeFileName(`${'ñandú/'.repeat(80)}ñ.jpg`, 1234567);
    assert.ok(Buffer.byteLength(`${name}.txt`) <= 255);
    assert.ok(!name.includes('\ufffd'));
    assert.ok(name.endsWith('_1234567'));
  });
});

describe('a year read from the file name', () => {
  test('is exported as a date only if it can be one', async () => {
    const add = (year: number | null, end: number | null): number => {
      const id = addDocument(`years/${year}-${end}.jpg`);
      db.prepare('INSERT INTO suggestion (document_id, year, end_year) VALUES (?, ?, ?)').run(id, year, end);
      return id;
    };
    const ids = { good: add(1851, 1898), wrong: add(9834, 9835), half: add(1851, 9835), corrected: add(9834, null) };
    await send('PUT', `/api/description/${ids.corrected}`, { date: 'c. 1834' });

    const [header, ...rows] = (await csv('documents')).split('\r\n').map((l) => l.split(';'));
    const [date, end] = ['Date', 'End date'].map((name) => header!.findIndex((h) => h.includes(name)));
    const of = (id: number) => {
      const row = rows.find((r) => r[0] === String(id))!;
      return [row[date!], row[end!]];
    };
    assert.deepEqual(of(ids.good), ['1851', '1898']);
    assert.deepEqual(of(ids.wrong), ['', '']);
    assert.deepEqual(of(ids.half), ['1851', '']);
    assert.deepEqual(of(ids.corrected), ['c. 1834', '']);
  });
});
