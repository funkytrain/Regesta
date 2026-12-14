import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { inTransaction, openDb, writeSetting, readSetting } from '../src/server/db.ts';

/**
 * Indexing from the terminal writes to the same database the server is using.
 * A save made meanwhile has to wait its turn, not fail.
 */
test('a save waits for another process to finish writing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regesta-lock-'));
  const path = join(dir, 'regesta.db');
  const db = openDb(path);

  const other = new Worker(
    `const { DatabaseSync } = require('node:sqlite');
     const { workerData, parentPort } = require('node:worker_threads');
     const db = new DatabaseSync(workerData);
     db.exec('BEGIN IMMEDIATE');
     db.exec("INSERT INTO setting VALUES ('other', 'yes')");
     parentPort.postMessage('locked');
     setTimeout(() => { db.exec('COMMIT'); db.close(); }, 300);`,
    { eval: true, workerData: path },
  );
  const finished = once(other, 'exit');
  await once(other, 'message');

  // It reads before writing, which without IMMEDIATE fails however long it waits.
  inTransaction(db, () => {
    assert.equal(readSetting(db, 'other'), 'yes', 'it sees what the other one wrote');
    writeSetting(db, 'mine', 'yes');
  });
  assert.equal(readSetting(db, 'mine'), 'yes');

  await finished;
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
