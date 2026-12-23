import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, readSetting, writeSetting, type DB } from '../src/server/db.ts';
import { GrampsReader } from '../src/server/gramps.ts';

/**
 * Where a Gramps tree may be read from. There are no accounts, so without a
 * limit anyone on the network could have the server read any file it can.
 */

let dir: string;
let db: DB;
let app: FastifyInstance;
let gramps: GrampsReader;

const NAMES = ['REGESTA_GRAMPS_ROOTS', 'REGESTA_ROOTS', 'APPDATA', 'LOCALAPPDATA', 'HOME', 'USERPROFILE', 'XDG_DATA_HOME'];
const original = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

function writeTree(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tree = new DatabaseSync(path);
  tree.exec(`CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT);
             INSERT INTO person VALUES ('h1', 'I1', 'Ana', 'Soler', '{}')`);
  tree.close();
}

const at = (...name: string[]) => join(dir, ...name);
const connect = (path: string) =>
  app.inject({ method: 'POST', url: '/api/gramps/connect', payload: { path } });
const refresh = () => app.inject({ method: 'POST', url: '/api/gramps/refresh' });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-gramps-access-'));
  for (const n of NAMES) delete process.env[n];
  process.env.HOME = process.env.USERPROFILE = at('home');
  process.env.APPDATA = at('home', 'roaming');
  writeTree(at('home', 'roaming', 'gramps', 'grampsdb', 'one', 'sqlite.db'));
  writeTree(at('trees', 'sqlite.db'));
  writeTree(at('trees-2', 'sqlite.db'));
  writeTree(at('private', 'sqlite.db'));

  db = openDb(at('data', 'regesta.db'));
  gramps = new GrampsReader(at('data', 'gramps-copy.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: at('thumbs'), gramps });
  await app.ready();
});

afterEach(async () => {
  for (const n of NAMES) {
    if (original[n] === undefined) delete process.env[n];
    else process.env[n] = original[n];
  }
  await app.close();
  gramps.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('where a tree may be read from', () => {
  test('a folder nobody made available is refused, and nothing is connected', async () => {
    for (const path of [
      at('private', 'sqlite.db'),
      at('home', 'roaming', 'gramps', 'grampsdb', '..', '..', '..', '..', 'private', 'sqlite.db'),
    ]) {
      const r = await connect(path);
      assert.equal(r.statusCode, 403, path);
      assert.match(r.json().error, /REGESTA_GRAMPS_ROOTS/);
    }
    assert.equal(readSetting(db, 'gramps_path'), null);
  });

  test('the answer does not say which files exist', async () => {
    writeFileSync(at('private', 'notes.txt'), 'private');
    const answers = await Promise.all(
      ['sqlite.db', 'notes.txt', 'no-such-file'].map((f) => connect(at('private', f))),
    );
    assert.deepEqual([...new Set(answers.map((r) => r.statusCode + r.body))].length, 1);
  });

  test('the folder where Gramps keeps its trees needs nothing', async () => {
    assert.equal((await connect(at('home', 'roaming', 'gramps', 'grampsdb', 'one', 'sqlite.db'))).statusCode, 200);
  });

  test('nor does one among the documents, which can be read anyway', async () => {
    writeTree(at('archive', 'tree', 'sqlite.db'));
    writeSetting(db, 'document_root', at('archive'));
    assert.equal((await connect(at('archive', 'tree', 'sqlite.db'))).statusCode, 200);
  });

  test('REGESTA_GRAMPS_ROOTS is the whole list when it is set', async () => {
    process.env.REGESTA_GRAMPS_ROOTS = [at('trees'), at('elsewhere')].join(delimiter);
    assert.equal((await connect(at('trees', 'sqlite.db'))).statusCode, 200);
    // Its name starts like the allowed one, but it is another folder.
    assert.equal((await connect(at('trees-2', 'sqlite.db'))).statusCode, 403);
    assert.equal(
      (await connect(at('home', 'roaming', 'gramps', 'grampsdb', 'one', 'sqlite.db'))).statusCode, 403);
    assert.equal(readSetting(db, 'gramps_path'), at('trees', 'sqlite.db'));
  });

  test('a link inside an allowed folder does not lead out of it', async () => {
    process.env.REGESTA_GRAMPS_ROOTS = at('trees');
    symlinkSync(at('private'), at('trees', 'way-out'), 'junction');
    assert.equal((await connect(at('trees', 'way-out', 'sqlite.db'))).statusCode, 403);
  });

  test('a tree connected before goes on working wherever it is', async () => {
    writeSetting(db, 'gramps_path', at('private', 'sqlite.db'));
    assert.equal((await refresh()).statusCode, 200);
    // And can be connected again, from the form shown when it fails.
    assert.equal((await connect(at('private', 'sqlite.db'))).statusCode, 200);

    process.env.REGESTA_GRAMPS_ROOTS = at('trees');
    assert.equal((await refresh()).statusCode, 200);
  });

  test('a file that is no database is not copied at all', async () => {
    process.env.REGESTA_GRAMPS_ROOTS = at('trees');
    writeFileSync(at('trees', 'notes.txt'), 'Dear cousin: '.repeat(500));
    // Where the copy would go: writing it would fail, and say something else.
    mkdirSync(at('data', 'gramps-copy.db.new', 'full'), { recursive: true });
    assert.equal((await connect(at('trees', 'notes.txt'))).statusCode, 422);
  });
});
