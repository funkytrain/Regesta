import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../src/server/db.ts';
import { index } from '../src/indexer/indexer.ts';
import { Watcher } from '../src/indexer/watcher.ts';

/**
 * Switching to another folder with files of the same name: each must keep its
 * own record. The second used to inherit what was written about the first.
 */

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-other-'));
  db = openDb(join(dir, 'regesta.db'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function folder(name: string, files: Record<string, string>): string {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text);
  return root;
}
const sweep = (root: string) => index(db, { root, thumbnailDir: join(dir, 't'), thumbnails: false });
const describe_ = (name: string, notes: string) =>
  db
    .prepare(
      `INSERT OR REPLACE INTO description (document_id, notes)
       SELECT id, ? FROM document WHERE path = ?`,
    )
    .run(notes, name);

/** What is on view, as 'file: notes'. */
const shown = () =>
  (
    db
      .prepare(
        `SELECT d.path, des.notes FROM document d
         LEFT JOIN description des ON des.document_id = d.id
         WHERE d.present = 1 ORDER BY d.path`,
      )
      .all() as Array<{ path: string; notes: string | null }>
  ).map((d) => `${d.path}: ${d.notes}`);

describe('switching to another folder', () => {
  test('a file called the same is another document, and back again', async () => {
    // The same length, which is the first thing that is compared.
    const a = folder('a', { 'book.txt': 'baptisms 1800', 'only-a.txt': 'x' });
    const b = folder('b', { 'book.txt': 'funerals 1900' });
    // Both were written just now, and a fast disk gives them the same time.
    utimesSync(join(b, 'book.txt'), new Date(), new Date(1990, 1, 1));
    await sweep(a);
    describe_('book.txt', 'about A');

    await sweep(b);
    assert.deepEqual(shown(), ['book.txt: null']);
    describe_('book.txt', 'about B');

    await sweep(a);
    assert.deepEqual(shown(), ['book.txt: about A', 'only-a.txt: null']);

    await sweep(b);
    assert.deepEqual(shown(), ['book.txt: about B']);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM document').get() as { n: number }).n, 3);
  });

  test('the same archive in another place keeps its records', async () => {
    const a = folder('a', { '1.txt': 'one', '2.txt': 'two', '3.txt': 'three', '4.txt': 'four' });
    await sweep(a);
    for (const n of [1, 2, 3, 4]) describe_(`${n}.txt`, `about ${n}`);

    cpSync(a, join(dir, 'moved'), { recursive: true });
    utimesSync(join(dir, 'moved', '2.txt'), new Date(), new Date(2001, 1, 1));
    // One of them was edited on the way.
    writeFileSync(join(dir, 'moved', '3.txt'), 'three, corrected');
    await sweep(join(dir, 'moved'));
    assert.deepEqual(shown(), ['1.txt: about 1', '2.txt: about 2', '3.txt: about 3', '4.txt: about 4']);
  });

  test('editing a file where it is does not make it another document', async () => {
    const a = folder('a', { 'book.txt': 'draft' });
    await sweep(a);
    describe_('book.txt', 'about A');
    writeFileSync(join(a, 'book.txt'), 'final version');
    await sweep(a);
    assert.deepEqual(shown(), ['book.txt: about A']);
  });

  test('changing again without waiting for the first to finish', async () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`a${i}.txt`, `a ${i}`]));
    const a = folder('a', many);
    const b = folder('b', { 'b.txt': 'b' });
    const watcher = new Watcher(db, { root: null, thumbnailDir: join(dir, 't'), sweepMinutes: 0, withText: false });
    try {
      const first = watcher.changeRoot(a);
      const second = watcher.changeRoot(b);
      await Promise.all([first, second]);
      assert.deepEqual(shown(), ['b.txt: null']);
      assert.equal(watcher.state.sweeping, false);
    } finally {
      await watcher.stop();
    }
  });
});

describe('a sweep stopped half way', () => {
  test('flags nothing as missing', async () => {
    const a = folder('a', { '1.txt': 'one', '2.txt': 'two', '3.txt': 'three' });
    await sweep(a);
    rmSync(join(a, '2.txt'));
    let asked = 0;
    await index(db, {
      root: a, thumbnailDir: join(dir, 't'), thumbnails: false, cancelled: () => asked++ > 0,
    });
    assert.equal(shown().length, 3);
    await sweep(a);
    assert.equal(shown().length, 2);
  });
});
