import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../src/server/db.ts';
import { index } from '../src/indexer/indexer.ts';
import { Watcher } from '../src/indexer/watcher.ts';
import { TextReader, pendingTexts } from '../src/indexer/text-reader.ts';

/**
 * The text inside the documents is read in the background. Indexing a folder
 * from the interface used to leave it unread, and the search found nothing
 * inside them without saying why.
 */

let dir: string;
let root: string;
let db: DB;
let logged: string[];
let reader: TextReader;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-text-'));
  root = join(dir, 'archive');
  mkdirSync(root);
  writeFileSync(join(root, 'will.txt'), 'Ante mi dicho escribano compareció Gaspar Molina');
  writeFileSync(join(root, 'photo.jpg'), 'not a text');
  db = openDb(join(dir, 'regesta.db'));
  logged = [];
  reader = new TextReader(db, (m) => logged.push(m));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const sweep = () => index(db, { root, thumbnailDir: join(dir, 'thumbs'), thumbnails: false });
const find = (word: string) =>
  db.prepare('SELECT document_id FROM document_search WHERE document_search MATCH ?').all(`"${word}"`).length;
const textOf = (name: string) =>
  db
    .prepare(
      'SELECT t.text, t.error, t.no_text_layer FROM document_text t JOIN document d ON d.id = t.document_id WHERE d.name = ?',
    )
    .get(name) as { text: string; error: string | null; no_text_layer: number } | undefined;

describe('reading the text of the documents', () => {
  test('follows the sweep of a folder just chosen', async () => {
    const watcher = new Watcher(db, { root: null, thumbnailDir: join(dir, 'thumbs'), sweepMinutes: 0 });
    await watcher.changeRoot(root);
    try {
      for (let i = 0; i < 100 && find('molina') === 0; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(find('molina'), 1);
    } finally {
      await watcher.stop();
    }
  });

  test('is done once, and again if the file changes', async () => {
    await sweep();
    await reader.run(root);
    assert.deepEqual(pendingTexts(db), []);
    assert.equal(reader.state.reading, false);

    writeFileSync(join(root, 'will.txt'), 'Ahora compareció otra persona, Ana Gil');
    await sweep();
    await reader.run(root);
    assert.equal(find('molina'), 0);
    assert.equal(find('gil'), 1);
  });

  test('tells apart what has no text from what cannot be read', async () => {
    writeFileSync(join(root, 'empty.txt'), '');
    writeFileSync(join(root, 'broken.pdf'), 'this is not a PDF');
    await sweep();
    await reader.run(root);

    assert.deepEqual({ ...textOf('empty.txt') }, { text: '', error: null, no_text_layer: 1 });
    assert.ok(textOf('broken.pdf')!.error);
    assert.equal(reader.state.unreadable, 1);
    assert.equal(find('molina'), 1, 'one that fails does not stop the rest');
    assert.ok(logged.some((m) => m.includes('broken.pdf')));

    // It would fail the same way on every sweep: it is left for when asked.
    assert.deepEqual(pendingTexts(db), []);
    assert.deepEqual(pendingTexts(db, { retry: true }).map((d) => d.path), ['broken.pdf']);
  });

  test('a file too large to load in memory is left unread instead of bringing the server down', async () => {
    writeFileSync(join(root, 'huge.txt'), 'x'.repeat(2 * 1024 * 1024));
    await sweep();
    process.env.REGESTA_MAX_TEXT_MB = '1';
    try {
      await reader.run(root);
    } finally {
      delete process.env.REGESTA_MAX_TEXT_MB;
    }
    assert.match(textOf('huge.txt')!.error!, /too large/);
    assert.equal(find('molina'), 1, 'the rest is still read');
    assert.deepEqual(pendingTexts(db), []);
  });

  test('a file that cannot be opened for now stays pending', async () => {
    await sweep();
    renameSync(root, `${root}-unplugged`);
    await reader.run(root);
    assert.equal(textOf('will.txt'), undefined);

    renameSync(`${root}-unplugged`, root);
    await reader.run(root);
    assert.equal(find('molina'), 1);
  });

  test('one that brought the server down is not tried again on every start', async () => {
    writeFileSync(join(root, 'other.txt'), 'Otra escritura distinta, de Ana Gil');
    await sweep();
    // What is left behind when the process dies half way.
    db.prepare(
      `INSERT INTO document_text (document_id, text, characters, hash, error)
       SELECT id, '', 0, hash, 'interrupted' FROM document WHERE name = 'will.txt'`,
    ).run();
    await reader.run(root);
    assert.equal(find('molina'), 0);
    assert.equal(find('gil'), 1);
    assert.deepEqual(pendingTexts(db, { retry: true }).map((d) => d.path), ['will.txt']);
  });

  test('stopping it on purpose leaves nothing half done', async () => {
    await sweep();
    const running = reader.run(root);
    reader.cancel();
    await running;
    assert.equal(textOf('will.txt'), undefined);
    assert.equal(find('molina'), 0);

    await reader.run(root);
    assert.equal(find('molina'), 1);
  });
});
