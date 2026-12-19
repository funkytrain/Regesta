import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Backups, copiesToKeep, validCopies } from '../src/server/backup.ts';
import { openDb, readSetting, writeSetting, type DB } from '../src/server/db.ts';

let data: string;
let dir: string;
let path: string;
let db: DB;

const backups = (keep = 7) => new Backups({ from: path, dir, keep });
const saved = () => readdirSync(dir).sort();
const on = (day: number) => new Date(2026, 2, day, 0, 30);

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'regesta-backup-'));
  dir = join(data, 'backups');
  path = join(data, 'regesta.db');
  db = openDb(path);
});

afterEach(() => {
  db.close();
  rmSync(data, { recursive: true, force: true });
});

describe('automatic backups', () => {
  test('hold what was just written, with the server still running', async () => {
    writeSetting(db, 'work', 'done');
    // This is what copying the file by hand misses: it is not in it yet.
    assert.ok(!readFileSync(path).includes('workdone'));

    assert.equal(await backups().runIfDue(on(1)), true);
    const copy = new DatabaseSync(join(dir, 'regesta-2026-03-01.db'));
    try {
      assert.equal(readSetting(copy, 'work'), 'done');
      assert.deepEqual({ ...(copy.prepare('PRAGMA integrity_check').get() as object) }, {
        integrity_check: 'ok',
      });
    } finally {
      copy.close();
    }
  });

  test('can be put back as the database', async () => {
    writeSetting(db, 'work', 'done');
    await backups().runIfDue(on(1));
    const restored = openDb(join(dir, 'regesta-2026-03-01.db'));
    assert.equal(readSetting(restored, 'work'), 'done');
    writeSetting(restored, 'more', 'work');
    restored.close();
  });

  test('are made once a day', async () => {
    const b = backups();
    assert.equal(await b.runIfDue(on(1)), true);
    assert.equal(await b.runIfDue(on(1)), false);
    assert.equal(await b.runIfDue(on(2)), true);
    assert.equal(saved().length, 2);
  });

  test('keep the most recent ones and touch nothing else', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'regesta-before-the-move.db'), 'mine');
    const b = backups(2);
    for (const day of [1, 2, 3, 4]) await b.runIfDue(on(day));
    assert.deepEqual(saved(), [
      'regesta-2026-03-03.db',
      'regesta-2026-03-04.db',
      'regesta-before-the-move.db',
    ]);
  });

  test('an interrupted one does not pass for good, nor stops the next', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'regesta-2026-03-01.db.partial'), 'half');
    assert.equal((await backups().status()).copies, 0);
    assert.equal(await backups().runIfDue(on(1)), true);
    assert.deepEqual(saved(), ['regesta-2026-03-01.db']);
  });

  test('one that fails says so, deletes nothing and clears up once it works', async () => {
    await backups(1).runIfDue(on(1));
    // A folder cannot be opened as a database.
    const broken = new Backups({ from: data, dir, keep: 1 });
    assert.equal(await broken.runIfDue(on(2)), false);
    assert.ok((await broken.status()).error);
    assert.deepEqual(saved(), ['regesta-2026-03-01.db']);

    const status = await backups(1).status();
    assert.equal(status.error, null);
    assert.equal(status.copies, 1);
    assert.ok(status.last);
  });

  test('none yet is not an error', async () => {
    const status = await backups().status();
    assert.deepEqual([status.copies, status.last, status.error], [0, null, null]);
    assert.ok(!existsSync(dir));
  });
});

test('REGESTA_BACKUPS says how many are kept', () => {
  assert.equal(copiesToKeep(undefined), 7);
  assert.equal(copiesToKeep(''), 7);
  assert.equal(copiesToKeep('nonsense'), 7);
  assert.equal(copiesToKeep('-1'), 7);
  assert.equal(copiesToKeep('30'), 30);
  assert.equal(copiesToKeep('0'), 0);
});

describe('changing them while running', () => {
  test('a copy now replaces today\'s, and works with the automatic ones off', async () => {
    const b = backups(0);
    assert.equal(await b.runIfDue(on(1)), false, 'off: nothing is made by itself');
    writeSetting(db, 'work', 'first');
    assert.equal(await b.runNow(on(1)), true);
    writeSetting(db, 'work', 'second');
    assert.equal(await b.runNow(on(1)), true);
    assert.deepEqual(saved(), ['regesta-2026-03-01.db']);
    const copy = new DatabaseSync(join(dir, 'regesta-2026-03-01.db'));
    try {
      assert.equal(readSetting(copy, 'work'), 'second');
    } finally {
      copy.close();
    }
  });

  test('a manual copy with them off keeps just the latest one', async () => {
    const b = backups(0);
    await b.runNow(on(1));
    await b.runNow(on(2));
    assert.deepEqual(saved(), ['regesta-2026-03-02.db']);
  });

  test('lowering the number deletes nothing until the next copy', async () => {
    const b = backups(5);
    for (const d of [1, 2, 3]) await b.runIfDue(on(d));
    b.setKeep(1);
    assert.equal(saved().length, 3);
    assert.equal((await b.status()).keep, 1);
    await b.runIfDue(on(4));
    assert.deepEqual(saved(), ['regesta-2026-03-04.db']);
  });

  test('turning them off stops them, and on again makes today\'s', async () => {
    const b = backups(3);
    b.setKeep(0);
    assert.equal(await b.runIfDue(on(1)), false);
    b.setKeep(2);
    assert.equal(await b.runIfDue(on(1)), true);
  });

  test('are listed with their size, the latest first', async () => {
    const b = backups();
    await b.runIfDue(on(1));
    await b.runIfDue(on(2));
    const list = await b.list();
    assert.deepEqual(list.map((f) => f.name), ['regesta-2026-03-02.db', 'regesta-2026-03-01.db']);
    assert.ok(list.every((f) => f.bytes > 0 && f.modified));
  });
});

test('the number asked for is a whole number within reason', () => {
  assert.equal(validCopies(0), 0);
  assert.equal(validCopies('14'), 14);
  assert.equal(validCopies(90), 90);
  for (const bad of [-1, 91, 1.5, 'x', '', null, undefined, NaN]) assert.equal(validCopies(bad), null, String(bad));
});
