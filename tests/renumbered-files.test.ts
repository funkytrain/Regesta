import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openDb, type DB } from '../src/server/db.ts';
import { index } from '../src/indexer/indexer.ts';
import { Watcher } from '../src/indexer/watcher.ts';

/**
 * Files that take the name another one had: pages numbered again, two names
 * swapped. What was written about each has to follow its contents. It used to
 * stay with the name, and so ended up beside the wrong image.
 */

let dir: string;
let root: string;
let db: DB;
let clock = 1_600_000_000;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-renumber-'));
  root = join(dir, 'archive');
  mkdirSync(root);
  db = openDb(join(dir, 'regesta.db'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Each file with a time of its own, as photographs have, and all as long. */
function put(name: string, contents: string): void {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), contents);
  utimesSync(join(root, name), ++clock, clock);
}
const mv = (from: string, to: string) => renameSync(join(root, from), join(root, to));
const sweep = () => index(db, { root, thumbnailDir: join(dir, 't'), thumbnails: false });

/** Writes about each document what its file contains. */
function describeAll(): void {
  for (const d of db.prepare('SELECT id, path FROM document WHERE present = 1').all() as Array<{ id: number; path: string }>) {
    db.prepare('INSERT OR REPLACE INTO description (document_id, notes) VALUES (?, ?)').run(
      d.id,
      readFileSync(join(root, d.path), 'utf8'),
    );
  }
}

/** What is on view: for each file, its contents and what is written about it. */
const shown = () =>
  (
    db
      .prepare(
        `SELECT d.path, des.notes FROM document d LEFT JOIN description des ON des.document_id = d.id
         WHERE d.present = 1 ORDER BY d.path`,
      )
      .all() as Array<{ path: string; notes: string | null }>
  ).map((d) => `${d.path}: ${readFileSync(join(root, d.path), 'utf8')} / ${d.notes}`);

async function start(files: Record<string, string>): Promise<void> {
  for (const [name, contents] of Object.entries(files)) put(name, contents);
  await sweep();
  describeAll();
}

describe('files that take the name of another', () => {
  test('pages numbered again from the last one', async () => {
    await start({ '1.txt': 'AAA', '2.txt': 'BBB' });
    mv('2.txt', '3.txt');
    mv('1.txt', '2.txt');
    const s = await sweep();
    assert.deepEqual(shown(), ['2.txt: AAA / AAA', '3.txt: BBB / BBB']);
    assert.deepEqual([s.moved, s.added, s.updated, s.missing], [2, 0, 0, 0]);
  });

  test('a new page put in at the beginning', async () => {
    await start({ '1.txt': 'AAA', '2.txt': 'BBB' });
    mv('2.txt', '3.txt');
    mv('1.txt', '2.txt');
    put('1.txt', 'NEW');
    await sweep();
    assert.deepEqual(shown(), ['1.txt: NEW / null', '2.txt: AAA / AAA', '3.txt: BBB / BBB']);
  });

  test('two names swapped, in different folders', async () => {
    await start({ 'P/1.txt': 'AAA', 'Q/1.txt': 'BBB' });
    mv('P/1.txt', 'x');
    mv('Q/1.txt', 'P/1.txt');
    mv('x', 'Q/1.txt');
    await sweep();
    assert.deepEqual(shown(), [`${join('P', '1.txt')}: BBB / BBB`, `${join('Q', '1.txt')}: AAA / AAA`]);
    // Each in the unit of the folder it is in now.
    const units = db
      .prepare('SELECT d.path, u.title FROM document d JOIN unit u ON u.id = d.unit_id ORDER BY d.path')
      .all() as Array<{ path: string; title: string }>;
    assert.deepEqual(units.map((u) => u.title), ['P', 'Q']);
  });

  test('the name of a file that was deleted: what was written about it waits for it', async () => {
    await start({ '1.txt': 'AAA', '2.txt': 'BBB' });
    rmSync(join(root, '1.txt'));
    mv('2.txt', '1.txt');
    const s = await sweep();
    assert.deepEqual(shown(), ['1.txt: BBB / BBB']);
    assert.equal(s.missing, 1);
    assert.equal((await sweep()).missing, 0);

    put('recovered.txt', 'AAA');
    await sweep();
    assert.deepEqual(shown(), ['1.txt: BBB / BBB', 'recovered.txt: AAA / AAA']);
  });

  test('a file edited in place is still the same document', async () => {
    await start({ '1.txt': 'AAA', '2.txt': 'BBB' });
    put('1.txt', 'EDITED');
    const s = await sweep();
    assert.deepEqual(shown(), ['1.txt: EDITED / AAA', '2.txt: BBB / BBB']);
    assert.deepEqual([s.updated, s.moved, s.added], [1, 0, 0]);
  });

  test('nor does it move because its date changed, or because there is a copy', async () => {
    await start({ '1.txt': 'AAA', '2.txt': 'BBB' });
    put('1.txt', 'AAA');
    copyFileSync(join(root, '1.txt'), join(root, 'copy.txt'));
    await sweep();
    assert.deepEqual(shown(), ['1.txt: AAA / AAA', '2.txt: BBB / BBB', 'copy.txt: AAA / null']);
  });

  test('whatever the files are renamed to', async () => {
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const contents = (n: number): string => `document ${String(n).padStart(6, '0')}`;
    let next = 8;
    await start(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${i}.txt`, contents(i)])));

    for (let round = 0; round < 60; round++) {
      const files = readdirSync(root);
      // Out of the way first, and then each under any of the names.
      for (const f of files) mv(f, `${f}.tmp`);
      const names = Array.from({ length: 12 }, (_, i) => `${i}.txt`);
      for (const f of files) {
        if (files.length > 4 && random(8) === 0) rmSync(join(root, `${f}.tmp`));
        else mv(`${f}.tmp`, names.splice(random(names.length), 1)[0]!);
      }
      const added = random(3) === 0 && names.length > 2 ? names[0]! : null;
      if (added) put(added, contents(next++));

      // Contents never seen, under the name of a file that is gone (now or in
      // an earlier round), is what editing that file looks like: the record
      // stays. It must be of one that is not on disk under any other name.
      const left = new Set(readdirSync(root).map((f) => readFileSync(join(root, f), 'utf8')));
      const known = db
        .prepare('SELECT d.present, des.notes FROM document d JOIN description des ON des.document_id = d.id WHERE d.path = ?')
        .get(added) as { present: number; notes: string } | undefined;
      const ofAdded = known && !left.has(known.notes) ? known.notes : 'null';

      await sweep();
      const now = shown();
      assert.equal(now.length, readdirSync(root).length, `round ${round}`);
      for (const line of now) {
        const [name, rest] = line.split(': ') as [string, string];
        const [file, written] = rest.split(' / ');
        assert.equal(written, name === added ? ofAdded : file, `round ${round}, ${line}`);
      }
      describeAll();
    }
  });

  test('seen by the watcher, in whatever order it is told', async () => {
    for (const order of [['1.txt', '2.txt', '3.txt'], ['3.txt', '2.txt', '1.txt']]) {
      rmSync(root, { recursive: true });
      mkdirSync(root);
      db.exec('DELETE FROM document');
      await start({ '1.txt': 'AAA', '2.txt': 'BBB' });
      mv('2.txt', '3.txt');
      mv('1.txt', '2.txt');
      put('1.txt', 'NEW');

      const watcher = new Watcher(db, { root, thumbnailDir: join(dir, 't'), sweepMinutes: 0, withText: false });
      const inner = watcher as unknown as { enqueue: (path: string) => void };
      for (const name of order) inner.enqueue(join(root, name));
      for (let i = 0; i < 400 && watcher.state.pending > 0; i++) await new Promise((r) => setTimeout(r, 25));
      assert.equal(watcher.state.pending, 0);
      assert.equal(watcher.state.processed, 3);
      await watcher.stop();
      assert.deepEqual(shown(), ['1.txt: NEW / null', '2.txt: AAA / AAA', '3.txt: BBB / BBB']);
    }
  });
});
