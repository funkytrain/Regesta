import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDb, readSetting, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';
import { Backups } from '../src/server/backup.ts';

/** The backups as the interface sees them. */

describe('the backups API', () => {
  let data: string;
  let db: DB;
  let app: FastifyInstance;
  let backups: Backups;
  const originalEnv = process.env.REGESTA_BACKUPS;

  before(async () => {
    data = mkdtempSync(join(tmpdir(), 'regesta-backups-api-'));
    db = openDb(join(data, 'regesta.db'));
    backups = new Backups({ from: join(data, 'regesta.db'), dir: join(data, 'backups'), keep: 7 });
    delete process.env.REGESTA_BACKUPS;
    app = Fastify({ logger: false });
    registerApi(app, { db, thumbnailDir: join(data, 't'), gramps: null, backups });
    await app.ready();
  });

  after(async () => {
    if (originalEnv === undefined) delete process.env.REGESTA_BACKUPS;
    else process.env.REGESTA_BACKUPS = originalEnv;
    backups.stop();
    await app.close();
    db.close();
    rmSync(data, { recursive: true, force: true });
  });

  test('says how many are kept and where that comes from, with nothing made yet', async () => {
    const r = (await app.inject({ method: 'GET', url: '/api/backups' })).json();
    assert.equal(r.available, true);
    assert.equal(r.keep, 7);
    assert.equal(r.source, 'default');
    assert.equal(r.copies, 0);
    assert.deepEqual(r.files, []);
  });

  test('makes one on demand and lists it', async () => {
    const made = await app.inject({ method: 'POST', url: '/api/backups/now' });
    assert.equal(made.statusCode, 200);
    const r = made.json();
    assert.equal(r.copies, 1);
    assert.equal(r.files.length, 1);
    assert.match(r.files[0].name, /^regesta-\d{4}-\d{2}-\d{2}\.db$/);
    assert.ok(r.last);
  });

  test('changes how many are kept, and remembers it', async () => {
    const put = await app.inject({ method: 'PUT', url: '/api/backups', payload: { keep: 3 } });
    assert.equal(put.statusCode, 200);
    assert.equal(put.json().keep, 3);
    assert.equal(put.json().source, 'setting');
    assert.equal(readSetting(db, 'backups_keep'), '3');
  });

  test('can be turned off', async () => {
    const r = (await app.inject({ method: 'PUT', url: '/api/backups', payload: { keep: 0 } })).json();
    assert.equal(r.keep, 0);
  });

  test('refuses what is not a sensible number of copies, and changes nothing', async () => {
    for (const keep of [-1, 1000, 'many', 2.5, null]) {
      const r = await app.inject({ method: 'PUT', url: '/api/backups', payload: { keep } });
      assert.equal(r.statusCode, 400, String(keep));
    }
    assert.equal(readSetting(db, 'backups_keep'), '0');
  });

  test('the variable is the source while nothing has been chosen', async () => {
    db.prepare("DELETE FROM setting WHERE key = 'backups_keep'").run();
    process.env.REGESTA_BACKUPS = '14';
    assert.equal((await app.inject({ method: 'GET', url: '/api/backups' })).json().source, 'env');
  });
});
