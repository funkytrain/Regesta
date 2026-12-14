import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { index } from '../src/indexer/indexer.ts';
import { openDb, type DB } from '../src/server/db.ts';

/**
 * A sweep lists the folder when it starts and flags what is missing when it
 * ends, which over a large archive is minutes later. What the watcher
 * registers in between is not on that list, but it is on disk.
 */

let dir: string;
let root: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-sweep-'));
  root = join(dir, 'archive');
  mkdirSync(join(root, 'A'), { recursive: true });
  writeFileSync(join(root, 'A', 'one.txt'), 'one');
  writeFileSync(join(root, 'A', 'two.txt'), 'two');
  db = openDb(join(dir, 'regesta.db'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const sweep = (during?: () => void) =>
  index(db, {
    root,
    thumbnailDir: join(dir, 'thumbs'),
    thumbnails: false,
    onProgress: (seen) => {
      if (seen === 1) during?.();
    },
  });

/** Registers a file the way the watcher does, without its wait. */
const register = (path: string) =>
  db.prepare("INSERT INTO document (path, name, bytes, hash) VALUES (?, 'x', 1, ?)").run(path, path);

const present = () =>
  (db.prepare('SELECT path FROM document WHERE present = 1 ORDER BY path').all() as Array<{ path: string }>)
    .map((d) => d.path.replaceAll('\\', '/'));

describe('what a sweep takes for missing', () => {
  test('not a file copied while it was running', async () => {
    const s = await sweep(() => {
      mkdirSync(join(root, 'B'));
      writeFileSync(join(root, 'B', 'three.txt'), 'three');
      register(join('B', 'three.txt'));
    });
    assert.equal(s.missing, 0);
    assert.deepEqual(present(), ['A/one.txt', 'A/two.txt', 'B/three.txt']);
  });

  test('a file that is gone', async () => {
    await sweep();
    rmSync(join(root, 'A', 'two.txt'));
    const s = await sweep();
    assert.equal(s.missing, 1);
    assert.deepEqual(present(), ['A/one.txt']);
  });

  test('a whole folder that is gone', async () => {
    await sweep();
    rmSync(join(root, 'A'), { recursive: true });
    assert.equal((await sweep()).missing, 2);
    assert.deepEqual(present(), []);
  });

  test('a file now called the same but for the capitals', async () => {
    // On Windows the old name still opens, and would stay as a duplicate.
    await sweep();
    renameSync(join(root, 'A', 'one.txt'), join(root, 'A', 'ONE.txt'));
    await sweep();
    assert.deepEqual(present(), ['A/ONE.txt', 'A/two.txt']);
  });

  test('a copy inside a skipped folder, even if it is on disk', async () => {
    mkdirSync(join(root, '#snapshot'));
    writeFileSync(join(root, '#snapshot', 'old.txt'), 'old');
    register(join('#snapshot', 'old.txt'));
    await sweep();
    assert.deepEqual(present(), ['A/one.txt', 'A/two.txt']);
  });
});
