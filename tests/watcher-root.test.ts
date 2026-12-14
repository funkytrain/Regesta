import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Watcher } from '../src/indexer/watcher.ts';

/**
 * On a fresh install no folder is saved yet. The watcher used not to exist
 * then, so choosing a folder from the interface indexed nothing until the
 * server was restarted.
 */

let root: string;
let thumbnails: string;
let db: DatabaseSync;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'regesta-watch-'));
  thumbnails = mkdtempSync(join(tmpdir(), 'regesta-watch-thumbs-'));
  mkdirSync(join(root, 'A'));
  writeFileSync(join(root, 'A', 'BAUTISMO JUAN GARCIA 1802.txt'), 'Baptism of Juan Garcia, 1802.');
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
});

after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(thumbnails, { recursive: true, force: true });
});

describe('watcher without a folder yet', () => {
  test('idles until a folder is chosen, then watches and sweeps it', async () => {
    const watcher = new Watcher(db, { root: null, thumbnailDir: thumbnails, sweepMinutes: 0 });

    watcher.start();
    await watcher.sweep();
    assert.equal(watcher.state.active, false);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM document').get() as { n: number }).n, 0);

    await watcher.changeRoot(root);
    try {
      assert.equal(watcher.state.active, true);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM document').get() as { n: number }).n, 1);
    } finally {
      await watcher.stop();
    }
  });
});
