import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../src/server/db.ts';
import { index } from '../src/indexer/indexer.ts';

/** Correcting the name of a file corrects the record read from it. */

let dir: string;
let root: string;
let db: DB;
const WRONG = 'BAUTISMO MARIA GARCIA 1820.jpg';
const RIGHT = 'MATRIMONIO MARIANA GARCIA 1802.jpg';

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-rename-'));
  root = join(dir, 'archive');
  mkdirSync(root);
  db = openDb(join(dir, 'regesta.db'));
  writeFileSync(join(root, WRONG), 'x');
  await sweep();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const sweep = () => index(db, { root, thumbnailDir: join(dir, 't'), thumbnails: false });
const rename = async (from: string, to: string) => {
  renameSync(join(root, from), join(root, to));
  const s = await sweep();
  assert.equal(s.moved, 1);
};
const read = () =>
  (
    db.prepare('SELECT record_type, name, year, status FROM suggestion').all() as Array<
      Record<string, unknown>
    >
  ).map((s) => Object.values(s).join(' '));
const find = (q: string) =>
  (db.prepare('SELECT COUNT(*) AS n FROM search WHERE search MATCH ?').get(q) as { n: number }).n;

describe('renaming a file', () => {
  test('reads its name again', async () => {
    await rename(WRONG, RIGHT);
    assert.deepEqual(read(), ['marriage MARIANA GARCIA 1802 pending']);
    assert.equal(find('mariana'), 1);
    assert.equal(find('1820'), 0);
  });

  test('a name that no longer says anything leaves nothing to review', async () => {
    await rename(WRONG, 'IMG_0001.jpg');
    assert.deepEqual(read(), []);
    await rename('IMG_0001.jpg', RIGHT);
    assert.deepEqual(read(), ['marriage MARIANA GARCIA 1802 pending']);
  });

  test('does not touch what was already reviewed', async () => {
    for (const status of ['accepted', 'rejected']) {
      db.prepare('UPDATE suggestion SET status = ?').run(status);
      const [from, to] = status === 'accepted' ? [WRONG, RIGHT] : [RIGHT, WRONG];
      await rename(from!, to!);
      assert.deepEqual(read(), [`baptism MARIA GARCIA 1820 ${status}`]);
    }
  });

  test('nor brings to review what was described by hand', async () => {
    db.exec(`DELETE FROM suggestion;
      INSERT INTO description (document_id, record_type) SELECT id, 'census' FROM document`);
    await rename(WRONG, RIGHT);
    assert.deepEqual(read(), []);
  });

  test('moving it to another folder leaves the reading alone', async () => {
    const before = db.prepare('SELECT id FROM suggestion').get();
    mkdirSync(join(root, 'Parish'));
    await rename(WRONG, join('Parish', WRONG));
    assert.deepEqual(db.prepare('SELECT id FROM suggestion').get(), before);
  });

  test('changing only its capitals keeps the document', async () => {
    db.exec("INSERT INTO description (document_id, notes) SELECT id, 'by hand' FROM document");
    await rename(WRONG, WRONG.toLowerCase());
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM document').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT notes FROM description').get() as { notes: string }).notes, 'by hand');
  });
});
