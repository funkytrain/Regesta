import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { openDb } from '../src/server/db.ts';
import { Watcher } from '../src/indexer/watcher.ts';

/**
 * A whole folder copied at once. Each file used to be processed as soon as it
 * settled, hundreds at a time, with their images in memory.
 */
test('files copied at once are processed one by one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regesta-queue-'));
  const root = join(dir, 'archive');
  mkdirSync(root);
  const db = openDb(join(dir, 'regesta.db'));
  const watcher = new Watcher(db, {
    root: null, thumbnailDir: join(dir, 'thumbs'), sweepMinutes: 0, withText: false,
  });

  // How many are being processed at the same time, seen from inside.
  const inner = watcher as unknown as {
    process: (path: string) => Promise<void>;
    enqueue: (path: string) => void;
  };
  const real = inner.process.bind(watcher);
  let now = 0;
  let most = 0;
  inner.process = async (path) => {
    most = Math.max(most, ++now);
    await real(path);
    now--;
  };

  try {
    await watcher.changeRoot(root);
    const image = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#ccc' } })
      .jpeg()
      .toBuffer();
    for (let i = 0; i < 20; i++) {
      const path = join(root, `${i}.jpg`);
      writeFileSync(path, Buffer.concat([image, Buffer.from(String(i))]));
      inner.enqueue(path);
    }
    assert.ok(watcher.state.pending >= 20);

    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM document').get() as { n: number }).n;
    for (let i = 0; i < 400 && (count() < 20 || watcher.state.pending > 0); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(count(), 20);
    assert.equal(watcher.state.pending, 0);
    assert.equal(most, 1);
  } finally {
    await watcher.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
