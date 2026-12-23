import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Backups } from '../src/server/backup.ts';
import { openDb, readSetting, writeSetting } from '../src/server/db.ts';

/** The copy made before a new version changes the database. */

let data: string;
let dir: string;
let path: string;

const NAME = /^regesta-before-update-\d{4}-\d{2}-\d{2}-\d{6}\.db$/;
const saved = () => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** Reads or changes the file without bringing it up to date. */
function raw<T>(file: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const OLD = `UPDATE setting SET value = 'old' WHERE key = 'search_index'`;
const columns = (db: DatabaseSync, table: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((c) => c.name);

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'regesta-before-update-'));
  dir = join(data, 'backups');
  path = join(data, 'regesta.db');
  const db = openDb(path);
  db.exec(`INSERT INTO document (id, path, name, bytes, hash) VALUES (1, 'x.txt', 'x.txt', 1, 'h');
           INSERT INTO description (document_id, notes) VALUES (1, 'my work')`);
  db.close();
});

afterEach(() => rmSync(data, { recursive: true, force: true }));

describe('the copy before an update', () => {
  test('is not made for a new database, nor for one that is up to date', () => {
    openDb(path).close();
    assert.deepEqual(saved(), []);
  });

  test('holds the database as it was', () => {
    raw(path, (db) => {
      db.exec(OLD);
      db.exec(`ALTER TABLE suggestion DROP COLUMN batch;
               UPDATE description SET gramps_id = 'I0001'`);
    });
    const said: string[] = [];
    openDb(path, (m) => said.push(m)).close();

    const [name, ...more] = saved();
    assert.match(name!, NAME);
    assert.deepEqual(more, []);
    assert.ok(said.some((m) => m.includes(name!)), 'it says where the copy is');

    raw(join(dir, name!), (copy) => {
      assert.equal(readSetting(copy, 'search_index'), 'old');
      assert.ok(!columns(copy, 'suggestion').includes('batch'));
      assert.deepEqual({ ...copy.prepare('SELECT notes, gramps_id FROM description').get() }, {
        notes: 'my work',
        gramps_id: 'I0001',
      });
      assert.equal(copy.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    });
    raw(path, (db) => {
      assert.notEqual(readSetting(db, 'search_index'), 'old');
      assert.ok(columns(db, 'suggestion').includes('batch'));
      assert.equal(db.prepare('SELECT gramps_id FROM description').get()!.gramps_id, null);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM document_person').get()!.n, 1);
    });

    openDb(path).close();
    assert.equal(saved().length, 1, 'once is enough');
  });

  test('is made for a database so old that it lacks whole tables', () => {
    raw(path, (db) => db.exec('DROP TABLE setting; DROP TABLE document_person'));
    openDb(path).close();
    assert.equal(saved().length, 1);
    raw(path, (db) => assert.equal(db.prepare('SELECT notes FROM description').get()!.notes, 'my work'));
  });

  test('can be put back, and is brought up to date again', () => {
    raw(path, (db) => db.exec(OLD));
    openDb(path).close();
    const restored = openDb(join(dir, saved()[0]!));
    assert.equal(restored.prepare('SELECT notes FROM description').get()!.notes, 'my work');
    assert.notEqual(readSetting(restored, 'search_index'), 'old');
    restored.close();
  });

  test('if it cannot be made, the database is left alone', () => {
    raw(path, (db) => {
      db.exec(OLD);
      db.exec('ALTER TABLE suggestion DROP COLUMN batch');
    });
    // A file where the folder should be.
    writeFileSync(dir, '');
    assert.throws(() => openDb(path), /Nothing has been changed/);
    raw(path, (db) => {
      assert.equal(readSetting(db, 'search_index'), 'old');
      assert.ok(!columns(db, 'suggestion').includes('batch'));
    });

    rmSync(dir);
    openDb(path).close();
    assert.equal(saved().length, 1, 'and it is done once it can be');
  });

  test('an update that fails halfway changes nothing', () => {
    raw(path, (db) => {
      db.exec(OLD);
      db.exec(`ALTER TABLE suggestion DROP COLUMN batch;
               UPDATE description SET gramps_id = 'I0001';
               CREATE TRIGGER no BEFORE UPDATE ON setting BEGIN SELECT RAISE(ABORT, 'stop here'); END`);
    });
    assert.throws(() => openDb(path), /stop here/);
    raw(path, (db) => {
      assert.ok(!columns(db, 'suggestion').includes('batch'));
      assert.equal(db.prepare('SELECT gramps_id FROM description').get()!.gramps_id, 'I0001');
    });
    assert.equal(saved().length, 1);
  });

  test('only the last three are kept, and the daily ones do not count', async () => {
    mkdirSync(dir);
    const others = ['regesta-2020-01-01.db', 'regesta-before-the-move.db'];
    const before = [1, 2, 3].map((n) => `regesta-before-update-2020-01-0${n}-120000.db`);
    for (const n of [...others, ...before]) writeFileSync(join(dir, n), 'x');
    raw(path, (db) => db.exec(OLD));
    openDb(path).close();
    const now = saved();
    assert.ok(others.every((n) => now.includes(n)));
    assert.deepEqual(now.filter((n) => NAME.test(n)).slice(0, 2), before.slice(1));
    assert.equal(now.filter((n) => NAME.test(n)).length, 3);

    // Nor do the daily ones push these out.
    const b = new Backups({ from: path, dir, keep: 1 });
    await b.runIfDue(new Date(2026, 2, 1));
    assert.equal(saved().filter((n) => NAME.test(n)).length, 3);
    assert.equal((await b.status()).copies, 1);
    const files = await b.list();
    assert.equal(files.length, 4);
    assert.equal(files.filter((f) => f.before_update).length, 3);
  });

  test('carries the work that was still in the WAL', () => {
    const server = openDb(path);
    writeSetting(server, 'work', 'done');
    server.exec(OLD);
    openDb(path).close();
    server.close();
    raw(join(dir, saved()[0]!), (copy) => assert.equal(readSetting(copy, 'work'), 'done'));
  });
});
