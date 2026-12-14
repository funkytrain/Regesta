import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { index } from '../src/indexer/indexer.ts';
import { openDb, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';

/**
 * What can be found about a document must not depend on which part of the
 * program touched it last: describing it used to drop the names read from
 * its file, and moving the file used to drop the description.
 */

let dir: string;
let root: string;
let db: DB;
let app: FastifyInstance;
const FILE = 'BAUTISMO YSABEL PASTOR 1596.txt';

const sweep = () => index(db, { root, thumbnailDir: join(dir, 'thumbs'), thumbnails: false });

/** The paths a search finds, with the folder separators made the same. */
const find = async (q: string): Promise<string[]> => {
  const r = await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent(q)}` });
  return (JSON.parse(r.body).results as Array<{ path: string }>).map((d) =>
    d.path.replaceAll('\\', '/'),
  );
};

const idOf = (name: string): number =>
  (db.prepare('SELECT id FROM document WHERE name = ?').get(name) as { id: number }).id;

const describeDocument = (id: number, payload: Record<string, string>) =>
  app.inject({ method: 'PUT', url: `/api/description/${id}`, payload });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-search-'));
  root = join(dir, 'archive');
  mkdirSync(join(root, 'A'), { recursive: true });
  mkdirSync(join(root, 'B'));
  writeFileSync(join(root, 'A', FILE), 'contents');
  db = openDb(join(dir, 'regesta.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: join(dir, 'thumbs'), gramps: null });
  await app.ready();
  await sweep();
});

after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('what the search finds', () => {
  test('describing a document keeps the other spellings of the names in its file', async () => {
    assert.deepEqual(await find('Isabel'), [`A/${FILE}`]);
    await describeDocument(idOf(FILE), { notes: 'copied at the diocesan archive' });
    assert.deepEqual(await find('Isabel'), [`A/${FILE}`]);
    assert.deepEqual(await find('diocesan'), [`A/${FILE}`]);
  });

  test('a moved file can still be found by its description', async () => {
    renameSync(join(root, 'A', FILE), join(root, 'B', FILE));
    assert.equal((await sweep()).moved, 1);
    assert.deepEqual(await find('diocesan'), [`B/${FILE}`]);
    assert.deepEqual(await find('Isabel'), [`B/${FILE}`]);
  });

  test('and so can one whose contents changed', async () => {
    writeFileSync(join(root, 'B', FILE), 'contents that are longer than before');
    assert.equal((await sweep()).updated, 1);
    assert.deepEqual(await find('diocesan'), [`B/${FILE}`]);
    assert.deepEqual(await find('Isabel'), [`B/${FILE}`]);
  });

  test('a database from an earlier version is indexed again on opening, once', () => {
    const path = join(dir, 'old.db');
    let old = openDb(path);
    const id = Number(
      old.prepare("INSERT INTO document (path, name, bytes, hash) VALUES ('x.txt', 'x.txt', 1, 'h')").run()
        .lastInsertRowid,
    );
    old.prepare("INSERT INTO description (document_id, notes) VALUES (?, 'diocesan')").run(id);
    // As the earlier version left it after moving the file.
    old.prepare("INSERT INTO search (title, text, kind, ref_id) VALUES ('x.txt', 'x.txt', 'document', ?)").run(id);
    old.prepare("DELETE FROM setting WHERE key = 'search_index'").run();
    old.close();

    const found = () =>
      old.prepare("SELECT ref_id FROM search WHERE search MATCH 'diocesan'").all().length;
    old = openDb(path);
    assert.equal(found(), 1);
    assert.equal((old.prepare('SELECT COUNT(*) AS n FROM search').get() as { n: number }).n, 1);

    old.exec('DELETE FROM search');
    old.close();
    old = openDb(path);
    assert.equal(found(), 0, 'up to date: there is no reason to index it again');
    old.close();
  });
});

describe('the place of a moved document in the scheme', () => {
  const unitOf = (name: string) =>
    db
      .prepare('SELECT u.id, u.title FROM document d LEFT JOIN unit u ON u.id = d.unit_id WHERE d.name = ?')
      .get(name) as { id: number | null; title: string | null };

  test('follows the folder when that is where it came from', () => {
    assert.equal(unitOf(FILE).title, 'B');
  });

  test('is kept when the user chose it', async () => {
    const chosen = Number(
      db.prepare("INSERT INTO unit (level, title) VALUES ('fonds', 'Baptisms')").run().lastInsertRowid,
    );
    await app.inject({
      method: 'POST',
      url: '/api/classification/assign',
      payload: { documents: [idOf(FILE)], unit: chosen },
    });
    renameSync(join(root, 'B', FILE), join(root, 'A', FILE));
    assert.equal((await sweep()).moved, 1);
    assert.equal(unitOf(FILE).id, chosen);
  });

  test('is kept when the user chose none', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/classification/assign',
      payload: { documents: [idOf(FILE)], unit: null },
    });
    renameSync(join(root, 'A', FILE), join(root, 'B', FILE));
    await sweep();
    assert.equal(unitOf(FILE).id, null);
  });
});
