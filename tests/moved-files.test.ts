import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, copyFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { index, indexOne } from '../src/indexer/indexer.ts';

/**
 * A file the user moves or renames keeps its content hash: it must be the
 * same document, with its description, not a new one next to an orphan.
 */

let root: string;
let thumbnails: string;
let db: DatabaseSync;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'regesta-move-'));
  thumbnails = mkdtempSync(join(tmpdir(), 'regesta-move-thumbs-'));
  mkdirSync(join(root, 'A'));
  mkdirSync(join(root, 'B'));
  writeFileSync(join(root, 'A', 'one.txt'), 'content of the first document');
  writeFileSync(join(root, 'A', 'two.txt'), 'content of the second document');
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
});

after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(thumbnails, { recursive: true, force: true });
});

const idOf = (path: string) =>
  (db.prepare('SELECT id FROM document WHERE path = ?').get(path) as { id: number } | undefined)?.id;

describe('moved and renamed files', () => {
  test('a move found by the sweep keeps the same document and its metadata', async () => {
    await index(db, { root, thumbnailDir: thumbnails, thumbnails: false });
    const id = idOf(join('A', 'one.txt'))!;
    db.prepare(`INSERT INTO description (document_id, notes) VALUES (?, 'by hand')`).run(id);

    renameSync(join(root, 'A', 'one.txt'), join(root, 'B', 'renamed.txt'));
    const s = await index(db, { root, thumbnailDir: thumbnails, thumbnails: false });

    assert.equal(s.moved, 1);
    assert.equal(s.added, 0);
    assert.equal(s.missing, 0);
    assert.equal(idOf(join('B', 'renamed.txt')), id);
    assert.equal(idOf(join('A', 'one.txt')), undefined);
    const row = db.prepare('SELECT name, present, unit_id FROM document WHERE id = ?').get(id) as {
      name: string; present: number; unit_id: number | null;
    };
    assert.equal(row.name, 'renamed.txt');
    assert.equal(row.present, 1);
    assert.ok(row.unit_id !== null);
    assert.ok(db.prepare('SELECT 1 FROM description WHERE document_id = ?').get(id));
  });

  test('a move seen by the watcher also keeps the document', async () => {
    const id = idOf(join('A', 'two.txt'))!;
    renameSync(join(root, 'A', 'two.txt'), join(root, 'B', 'two-moved.txt'));
    const got = await indexOne(db, root, join(root, 'B', 'two-moved.txt'), thumbnails);
    assert.equal(got, id);
    assert.equal(idOf(join('A', 'two.txt')), undefined);
  });

  test('a copy, with the original still in place, is a new document', async () => {
    copyFileSync(join(root, 'B', 'renamed.txt'), join(root, 'A', 'copy.txt'));
    const s = await index(db, { root, thumbnailDir: thumbnails, thumbnails: false });
    assert.equal(s.moved, 0);
    assert.equal(s.added, 1);
    assert.ok(idOf(join('B', 'renamed.txt')));
    assert.ok(idOf(join('A', 'copy.txt')));
  });
});
