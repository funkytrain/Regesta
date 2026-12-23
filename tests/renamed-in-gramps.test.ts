import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, type DB } from '../src/server/db.ts';
import { GrampsReader } from '../src/server/gramps.ts';
import { indexDocument } from '../src/server/search-index.ts';

/**
 * A name corrected in Gramps. Regesta keeps the name of whoever it links, to
 * find them by it, and went on with the old one until they were linked again.
 */

let dir: string;
let db: DB;
let app: FastifyInstance;
let gramps: GrampsReader;

type People = Record<string, [given: string, surname: string]>;

function writeTree(name: string, people: People): void {
  const path = join(dir, name);
  rmSync(path, { force: true });
  const tree = new DatabaseSync(path);
  tree.exec('CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT)');
  const add = tree.prepare("INSERT INTO person VALUES (?, ?, ?, ?, '{}')");
  for (const [id, [given, surname]] of Object.entries(people)) add.run(`h${id}`, id, given, surname);
  tree.close();
}

const call = async (method: InjectOptions['method'], url: string, payload?: object) => {
  const r = await app.inject({ method, url, payload });
  assert.equal(r.statusCode, 200, `${method} ${url}: ${r.body}`);
  return JSON.parse(r.body);
};
const connect = (name: string) => call('POST', '/api/gramps/connect', { path: join(dir, name) });
const refresh = () => call('POST', '/api/gramps/refresh');
const find = async (q: string): Promise<string[]> =>
  (await call('GET', `/api/search?q=${encodeURIComponent(q)}`)).results.map((d: { name: string }) => d.name).sort();
const suggested = async (q: string): Promise<string[]> =>
  (await call('GET', `/api/people?q=${encodeURIComponent(q)}`)).map((p: { name: string }) => p.name);
const names = () =>
  (db.prepare('SELECT name FROM person ORDER BY id').all() as Array<{ name: string }>).map((p) => p.name);

const TREE: People = { I1: ['Casilda', 'Monreal'], I2: ['Fadrique', 'Belda'] };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-renamed-'));
  mkdirSync(join(dir, 'data'));
  process.env.REGESTA_GRAMPS_ROOTS = dir;
  db = openDb(join(dir, 'data/regesta.db'));
  gramps = new GrampsReader(join(dir, 'data/gramps-copy.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: dir, gramps });
  await app.ready();

  for (const [id, name] of [[1, 'one.jpg'], [2, 'two.jpg'], [3, 'three.jpg']] as const) {
    db.prepare('INSERT INTO document (id, path, name, bytes, hash) VALUES (?, ?, ?, 1, ?)').run(id, name, name, name);
    indexDocument(db, id);
  }
  writeTree('tree.db', TREE);
  await connect('tree.db');
  // On the record of one document, and in an entry marked over another.
  await call('POST', '/api/gramps/link', { document: 1, gramps_id: 'I2' });
  const entry = await call('POST', '/api/entries/2', { crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } });
  await call('POST', `/api/entry/${entry.id}/people`, { gramps_id: 'I2', role: 'witness' });
  await call('POST', '/api/gramps/link', { document: 3, gramps_id: 'I1' });
});

afterEach(async () => {
  delete process.env.REGESTA_GRAMPS_ROOTS;
  await app.close();
  gramps.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('a name corrected in Gramps', () => {
  test('is the one they are found by once the copy is refreshed', async () => {
    writeTree('tree.db', { ...TREE, I2: ['Fadrique', 'Toledo'] });
    await refresh();

    assert.deepEqual(await find('Toledo'), ['one.jpg', 'two.jpg']);
    assert.deepEqual(await find('Belda'), []);
    assert.deepEqual(await find('Monreal'), ['three.jpg'], 'the others stay');
    assert.deepEqual(names(), ['Fadrique Toledo', 'Casilda Monreal']);
  });

  test('is suggested in any spelling, and no longer by the old one', async () => {
    writeTree('tree.db', { ...TREE, I2: ['Ysabel', 'Ximenez'] });
    await refresh();
    assert.deepEqual(await suggested('Isabel Jimenez'), ['Ysabel Ximenez']);
    assert.deepEqual(await suggested('Belda'), []);
  });

  test('is suggested so too when it arrives by linking them again', async () => {
    await call('POST', '/api/matches/accept', {
      links: [{ document: 3, gramps_id: 'I2', name: 'Ysabel Ximenez', role: 'subject' }],
    });
    assert.deepEqual(await suggested('Isabel Jimenez'), ['Ysabel Ximenez']);
    assert.deepEqual(await suggested('Belda'), []);
  });

  test('and is put right if an earlier version left half of it', async () => {
    db.exec("UPDATE person SET match_key = 'OLD' WHERE gramps_id = 'I2'");
    await refresh();
    assert.notEqual(db.prepare("SELECT match_key FROM person WHERE gramps_id = 'I2'").get()!.match_key, 'OLD');
  });

  test('whoever is not in the tree, or has no name there, keeps theirs', async () => {
    await call('POST', '/api/gramps/link', { document: 3, name: 'Tello Arce' });
    writeTree('tree.db', { I2: ['', ''], I9: ['Nuño', 'Vela'] });
    await refresh();
    assert.deepEqual(names(), ['Fadrique Belda', 'Casilda Monreal', 'Tello Arce'], 'and nobody is added');
    assert.deepEqual(await find('Belda'), ['one.jpg', 'two.jpg']);
  });

  test('connecting another tree renames nobody: there I2 is someone else', async () => {
    writeTree('other.db', { I1: ['Nuño', 'Vela'], I2: ['Urraca', 'Sanz'] });
    await connect('other.db');
    assert.deepEqual(names(), ['Fadrique Belda', 'Casilda Monreal']);

    await connect('tree.db');
    assert.deepEqual(names(), ['Fadrique Belda', 'Casilda Monreal']);
  });

  test('a refresh that fails changes no name', async () => {
    writeTree('tree.db', {});
    const r = await app.inject({ method: 'POST', url: '/api/gramps/refresh' });
    assert.equal(r.statusCode, 422);
    assert.deepEqual(names(), ['Fadrique Belda', 'Casilda Monreal']);
  });
});
