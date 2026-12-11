import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, readSetting, writeSetting, type DB } from '../src/server/db.ts';

/**
 * Whatever is indexed can be read by anyone on the network, and there are no
 * accounts: which folder is indexed cannot be up to whoever asks. Nor can a
 * request be enough to delete what has been catalogued.
 */

let dir: string;
let db: DB;
let app: FastifyInstance;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-folder-'));
  for (const f of ['archive/inside', 'archive-2', 'older', 'private', 'declared']) {
    mkdirSync(join(dir, f), { recursive: true });
  }
  // A junction needs no privileges on Windows; elsewhere the type is ignored.
  symlinkSync(join(dir, 'private'), join(dir, 'archive', 'way-out'), 'junction');

  db = openDb(join(dir, 'data', 'regesta.db'));
  writeSetting(db, 'document_root', join(dir, 'archive'));
  db.prepare('INSERT INTO index_run (root) VALUES (?)').run(join(dir, 'older'));

  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: join(dir, 'thumbs') });
  await app.ready();
});

after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  delete process.env.REGESTA_ROOTS;
  writeSetting(db, 'document_root', join(dir, 'archive'));
});

const choose = (path: string, rest: object = {}) =>
  app.inject({ method: 'POST', url: '/api/folder', payload: { path, ...rest } });

describe('choosing the indexed folder', () => {
  test('a folder nobody made available is refused, and nothing changes', async () => {
    for (const path of [
      join(dir, 'private'),
      dir,
      join(dir, 'archive', '..', 'private'),
      // Its name starts like the allowed one, but it is another folder.
      join(dir, 'archive-2'),
    ]) {
      assert.equal((await choose(path)).statusCode, 403, path);
    }
    assert.equal(readSetting(db, 'document_root'), join(dir, 'archive'));
  });

  test('a link inside an allowed folder does not lead out of it', async () => {
    assert.equal((await choose(join(dir, 'archive', 'way-out'))).statusCode, 403);
  });

  test('the answer does not say which other folders exist', async () => {
    const there = await choose(join(dir, 'private'));
    const missing = await choose(join(dir, 'no-such-folder'));
    assert.equal(there.statusCode, missing.statusCode);
    assert.equal(there.body, missing.body);
  });

  test('a subfolder, or one indexed before, can be chosen', async () => {
    assert.equal((await choose(join(dir, 'archive', 'inside'))).statusCode, 200);
    assert.equal((await choose(join(dir, 'older'))).statusCode, 200);
    assert.equal(readSetting(db, 'document_root'), join(dir, 'older'));
  });

  test('an allowed folder that is not there is reported as such', async () => {
    assert.equal((await choose(join(dir, 'archive', 'gone'))).statusCode, 404);
  });

  test('REGESTA_ROOTS is the whole list when it is set', async () => {
    process.env.REGESTA_ROOTS = [join(dir, 'declared'), join(dir, 'archive-2')].join(delimiter);
    assert.equal((await choose(join(dir, 'declared'))).statusCode, 200);
    assert.equal((await choose(join(dir, 'archive-2'))).statusCode, 200);
    assert.equal((await choose(join(dir, 'older'))).statusCode, 403);
  });

  test('only what can be chosen is offered', async () => {
    const { candidates } = (await app.inject({ url: '/api/folder' })).json() as {
      candidates: Array<{ path: string }>;
    };
    const paths = candidates.map((c) => c.path);
    assert.ok(paths.includes(join(dir, 'archive', 'inside')));
    assert.ok(paths.includes(join(dir, 'older')));
    assert.ok(!paths.includes(join(dir, 'private')));
    assert.equal(new Set(paths).size, paths.length, 'none is offered twice');
  });
});

test('changing folder never deletes what was catalogued', async () => {
  const id = Number(
    db
      .prepare("INSERT INTO document (path, name, hash, bytes) VALUES ('a.pdf', 'a.pdf', 'h', 1)")
      .run().lastInsertRowid,
  );
  db.prepare("INSERT INTO description (document_id, title) VALUES (?, 'years of work')").run(id);

  // `forget` is what used to delete it.
  assert.equal((await choose(join(dir, 'older'), { forget: true })).statusCode, 200);
  assert.deepEqual(
    { ...(db.prepare('SELECT title FROM description WHERE document_id = ?').get(id) as object) },
    { title: 'years of work' },
  );
});
