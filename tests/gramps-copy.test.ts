import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, type DB } from '../src/server/db.ts';
import { GrampsReader } from '../src/server/gramps.ts';

/**
 * Bringing in a copy of the tree. The copy at hand used to be overwritten
 * before looking at what replaced it: a wrong path, or a file caught half
 * written, left Regesta with no tree and with the wrong path saved.
 */

let dir: string;
let db: DB;
let app: FastifyInstance;
let gramps: GrampsReader;

/** A tree with that many people in it. */
function writeTree(path: string, people: number): void {
  rmSync(path, { force: true });
  const bd = new DatabaseSync(path);
  bd.exec('CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT)');
  const add = bd.prepare("INSERT INTO person VALUES (?, ?, ?, 'Soler', '{}')");
  bd.exec('BEGIN');
  for (let i = 0; i < people; i++) add.run(`h${i}`, `I${i}`, `Persona ${i}`);
  bd.exec('COMMIT');
  bd.close();
}

const at = (name: string) => join(dir, name);

const post = async (what: 'connect' | 'refresh', path?: string) => {
  const r = await app.inject({ method: 'POST', url: `/api/gramps/${what}`, payload: { path } });
  return { code: r.statusCode, data: JSON.parse(r.body) };
};
const status = async () => JSON.parse((await app.inject({ url: '/api/gramps/status' })).body);
const peopleFound = async () =>
  (JSON.parse((await app.inject({ url: '/api/gramps/people?q=soler' })).body) as unknown[]).length;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-tree-copy-'));
  mkdirSync(at('data'));
  process.env.REGESTA_GRAMPS_ROOTS = dir;
  db = openDb(at('data/regesta.db'));
  gramps = new GrampsReader(at('data/gramps-copy.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: dir, gramps });
  await app.ready();
  writeTree(at('sqlite.db'), 3);
});

afterEach(async () => {
  delete process.env.REGESTA_GRAMPS_ROOTS;
  await app.close();
  gramps.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** What is not a tree, and how it gets to a path. */
const NOT_TREES: Array<[string, (path: string) => void]> = [
  ['a file that is no database', (p) => writeFileSync(p, 'Dear cousin: '.repeat(500))],
  ['an empty file', (p) => writeFileSync(p, '')],
  ['a folder', (p) => { rmSync(p, { force: true }); mkdirSync(p); }],
  ['nothing at all', (p) => rmSync(p, { force: true })],
  ['a tree with nobody in it', (p) => writeTree(p, 0)],
  ['a tree cut short', (p) => {
    writeTree(p, 3000);
    const whole = readFileSync(p);
    writeFileSync(p, whole.subarray(0, Math.floor(whole.length / 2)));
  }],
  ['the database of Regesta, which has people too', (p) => {
    rmSync(p, { force: true });
    const other = openDb(p);
    other.exec("INSERT INTO person (gramps_id, name) VALUES ('I1', 'Ana Soler')");
    other.close();
  }],
];

describe('the copy of the Gramps tree', () => {
  test('a tree is connected, and refreshed with what it has gained', async () => {
    const { code, data } = await post('connect', at('sqlite.db'));
    assert.equal(code, 200);
    assert.equal(data.summary.people, 3);
    assert.equal(await peopleFound(), 3);

    writeTree(at('sqlite.db'), 5);
    assert.equal((await post('refresh')).data.summary.people, 5);
    assert.equal(await peopleFound(), 5);
  });

  for (const [what, write] of NOT_TREES) {
    test(`connecting ${what} leaves the tree there was`, async () => {
      await post('connect', at('sqlite.db'));
      const before = await status();
      write(at('other.db'));

      const { code, data } = await post('connect', at('other.db'));
      assert.ok(code >= 400 && code < 500, String(code));
      assert.ok(data.error);
      assert.deepEqual(await status(), before, 'neither the path nor the copy changes');
      assert.equal(await peopleFound(), 3);
    });

    test(`refreshing from ${what} leaves the tree there was`, async () => {
      await post('connect', at('sqlite.db'));
      const before = await status();
      write(at('sqlite.db'));

      const { code, data } = await post('refresh');
      assert.ok(code >= 400 && code < 500, String(code));
      assert.ok(data.error);
      assert.deepEqual(await status(), before);
      assert.equal(await peopleFound(), 3);
    });

    test(`${what}, with no tree before, connects nothing`, async () => {
      write(at('other.db'));
      assert.ok((await post('connect', at('other.db'))).code >= 400);
      assert.deepEqual(await status(), { configured: false });
    });
  }

  test('nothing is left behind, whether it worked or not', async () => {
    await post('connect', at('sqlite.db'));
    for (const [, write] of NOT_TREES) {
      rmSync(at('other.db'), { recursive: true, force: true });
      write(at('other.db'));
      await post('connect', at('other.db'));
    }
    assert.deepEqual(
      readdirSync(at('data')).filter((f) => !f.startsWith('regesta.db')),
      ['gramps-copy.db'],
    );
  });

  test('several at once end in a whole tree', async () => {
    writeTree(at('large.db'), 4000);
    const all = await Promise.all([
      post('connect', at('sqlite.db')), post('connect', at('large.db')),
      post('connect', at('sqlite.db')), post('connect', at('large.db')),
    ]);
    assert.deepEqual(all.map((r) => [r.code, r.data.summary?.people]), [
      [200, 3], [200, 4000], [200, 3], [200, 4000],
    ]);
    // Whichever came last, the path saved is the one of the tree in use.
    const { path, summary } = await status();
    assert.equal(summary.people, path === at('large.db') ? 4000 : 3);
    assert.equal(await peopleFound(), path === at('large.db') ? 20 : 3);
  });

  test('a copy that an earlier version spoilt is not taken for a tree', async () => {
    await post('connect', at('sqlite.db'));
    gramps.close();
    writeFileSync(at('data/gramps-copy.db'), 'not a tree');
    assert.equal((await status()).available, false);

    assert.equal((await post('connect', at('sqlite.db'))).code, 200);
    assert.equal((await status()).available, true);
  });
});
