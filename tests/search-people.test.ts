import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { openDb, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';
import { indexDocument } from '../src/server/search-index.ts';
import type { GrampsReader } from '../src/server/gramps.ts';

/**
 * A witness or a godmother named in no file name is only in the links. They
 * were left out of the search, so the documents where they appear could not
 * be found by writing their name.
 */

let dir: string;
let db: DB;
let app: FastifyInstance;
/** Names in the tree, which can be corrected there. */
let tree: Record<string, string>;

const gramps = {
  open: () => true,
  person: (id: string) => (tree[id] ? { handle: id, gramps_id: id, name: tree[id], surname: '', gender: null } : null),
  people: () => Object.entries(tree).map(([gramps_id, name]) => ({ gramps_id, name })),
  eventsWithPerson: () => [
    { event_id: 'E1', type: 'Baptism', type_code: 15, date: '1701', year: 1701, place: null, person_id: 'I1', person: tree.I1, citations: 0 },
  ],
} as unknown as GrampsReader;

const call = async (method: InjectOptions['method'], url: string, payload?: object) => {
  const r = await app.inject({ method, url, payload });
  assert.equal(r.statusCode, 200, `${method} ${url}: ${r.body}`);
  return JSON.parse(r.body);
};
const find = async (q: string): Promise<string[]> =>
  (await call('GET', `/api/search?q=${encodeURIComponent(q)}`)).results.map((d: { name: string }) => d.name).sort();

function add(name: string): number {
  const id = Number(
    db.prepare('INSERT INTO document (path, name, bytes, hash) VALUES (?, ?, 1, ?)').run(name, name, name)
      .lastInsertRowid,
  );
  indexDocument(db, id);
  return id;
}
const entryOf = async (doc: number): Promise<number> =>
  (await call('POST', `/api/entries/${doc}`, { crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } })).id;

let one: number;
let two: number;

beforeEach(async () => {
  tree = { I1: 'Casilda Monreal Tormo', I2: 'Fadrique Belda' };
  dir = mkdtempSync(join(tmpdir(), 'regesta-search-people-'));
  db = openDb(join(dir, 'regesta.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: dir, gramps });
  await app.ready();
  one = add('one.jpg');
  two = add('two.jpg');
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('searching for someone linked to a document', () => {
  test('finds who appears in an entry, until they are taken out', async () => {
    const entry = await entryOf(one);
    const link = await call('POST', `/api/entry/${entry}/people`, { name: 'Ysabel Ximenez', role: 'godmother' });
    assert.deepEqual(await find('Ysabel'), ['one.jpg']);
    assert.deepEqual(await find('Isabel Jimenez'), ['one.jpg'], 'in any spelling');
    assert.deepEqual(await find('two -Ximenez'), ['two.jpg']);

    await call('DELETE', `/api/link/${link.id}`);
    assert.deepEqual(await find('Ysabel'), []);
  });

  test('and stops finding them when the entry goes', async () => {
    const entry = await entryOf(one);
    await call('POST', `/api/entry/${entry}/people`, { name: 'Ysabel Ximenez', role: 'godmother' });
    await call('DELETE', `/api/entry/${entry}`);
    assert.deepEqual(await find('Ysabel'), []);
  });

  test('finds who is added to the record, until they are taken off', async () => {
    await call('POST', '/api/gramps/link', { document: one, gramps_id: 'I2' });
    await call('POST', '/api/gramps/link', { document: two, name: 'Ysabel Ximenez' });
    assert.deepEqual(await find('Fadrique'), ['one.jpg']);
    assert.deepEqual(await find('Isabel'), ['two.jpg']);

    await call('POST', '/api/gramps/link', { document: one, gramps_id: 'I2', remove: true });
    assert.deepEqual(await find('Fadrique'), []);
  });

  test('finds who is linked from the People screen', async () => {
    await call('POST', '/api/matches/accept', {
      links: [{ document: two, gramps_id: 'I2', name: 'Fadrique Belda', role: 'subject' }],
    });
    assert.deepEqual(await find('Belda'), ['two.jpg']);
  });

  test('and who is linked in bulk', async () => {
    db.prepare(
      `INSERT INTO suggestion (document_id, record_type, name, year, confidence, status)
       VALUES (?, 'baptism', 'CASILDA MONREAL TORMO', 1701, 1, 'accepted')`,
    ).run(one);
    // The name read from the file finds it too: what is looked at is hers.
    const indexed = () => (db.prepare('SELECT text FROM search WHERE rowid = ?').get(one) as { text: string }).text;
    assert.doesNotMatch(indexed(), /Casilda Monreal Tormo/);
    assert.equal((await call('POST', '/api/matches/accept-certain')).saved, 1);
    assert.match(indexed(), /Casilda Monreal Tormo/);
  });

  test('a name corrected in the tree is found in every document of theirs', async () => {
    await call('POST', '/api/gramps/link', { document: one, gramps_id: 'I2' });
    tree.I2 = 'Fadrique Toledo';
    await call('POST', '/api/gramps/link', { document: two, gramps_id: 'I2' });
    assert.deepEqual(await find('Toledo'), ['one.jpg', 'two.jpg']);
    assert.deepEqual(await find('Belda'), []);
  });

  test('describing the document afterwards keeps them', async () => {
    await call('POST', '/api/gramps/link', { document: one, gramps_id: 'I2' });
    await call('PUT', `/api/description/${one}`, { notes: 'copied in Valverde' });
    assert.deepEqual(await find('Fadrique Valverde'), ['one.jpg']);
  });

  test('links made with an earlier version are found on opening', async () => {
    await call('POST', '/api/gramps/link', { document: one, gramps_id: 'I2' });
    const path = join(dir, 'old.db');
    db.prepare('VACUUM INTO ?').run(path);
    let old = openDb(path);
    old.exec(`DELETE FROM search;
              INSERT INTO search (rowid, title, text, kind, ref_id) SELECT id, name, name, 'document', id FROM document;
              UPDATE setting SET value = '3' WHERE key = 'search_index'`);
    old.close();
    old = openDb(path);
    assert.equal(old.prepare("SELECT ref_id FROM search WHERE search MATCH 'fadrique'").all().length, 1);
    old.close();
  });
});
