import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openDb, type DB } from '../src/server/db.ts';
import { index } from '../src/indexer/indexer.ts';

/**
 * The scheme starts out from the folders, but then it is the user's. A unit
 * renamed or moved used to be created again by the next file in its folder.
 */

let dir: string;
let root: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-units-'));
  root = join(dir, 'archive');
  db = openDb(join(dir, 'regesta.db'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function add(path: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), path);
}
const sweep = () => index(db, { root, thumbnailDir: join(dir, 't'), thumbnails: false });
const rename = (from: string, to: string) =>
  db.prepare('UPDATE unit SET title = ? WHERE title = ?').run(to, from);

/** The scheme, as 'Fonds > Section: documents'. */
function scheme(): string[] {
  const units = db.prepare('SELECT id, parent_id, title FROM unit').all() as Array<{
    id: number; parent_id: number | null; title: string;
  }>;
  const path = (id: number | null): string[] => {
    const u = units.find((x) => x.id === id);
    return u ? [...path(u.parent_id), u.title] : [];
  };
  const n = db.prepare('SELECT COUNT(*) AS n FROM document WHERE unit_id = ?');
  return units
    .map((u) => `${path(u.id).join(' > ')}: ${(n.get(u.id) as { n: number }).n}`)
    .sort();
}

describe('the unit of a folder', () => {
  test('is still its unit after being renamed', async () => {
    add('Parish/Baptisms/1.txt');
    await sweep();
    rename('Baptisms', 'Libros de bautismos');
    rename('Parish', 'Parroquia de Ayora');
    add('Parish/Baptisms/2.txt');
    add('Parish/Deaths/3.txt');
    await sweep();
    assert.deepEqual(scheme(), [
      'Parroquia de Ayora > Deaths: 1',
      'Parroquia de Ayora > Libros de bautismos: 2',
      'Parroquia de Ayora: 0',
    ]);
  });

  test('and after being moved to another place of the scheme', async () => {
    add('Parish/Baptisms/1.txt');
    add('Court/4.txt');
    await sweep();
    db.exec("UPDATE unit SET parent_id = (SELECT id FROM unit WHERE title = 'Court') WHERE title = 'Baptisms'");
    add('Parish/Baptisms/2.txt');
    await sweep();
    assert.deepEqual(scheme(), ['Court > Baptisms: 2', 'Court: 1', 'Parish: 0']);
  });

  test('one created by hand beforehand is used', async () => {
    db.exec("INSERT INTO unit (level, title) VALUES ('fonds', 'Parish')");
    add('Parish/1.txt');
    await sweep();
    assert.deepEqual(scheme(), ['Parish: 1']);
  });

  test('a file moved to the folder of a renamed unit goes to that unit', async () => {
    add('Parish/1.txt');
    add('Court/2.txt');
    await sweep();
    rename('Court', 'Juzgado');
    rmSync(join(root, 'Parish/1.txt'));
    mkdirSync(join(root, 'Court'), { recursive: true });
    writeFileSync(join(root, 'Court/moved.txt'), 'Parish/1.txt');
    await sweep();
    assert.deepEqual(scheme(), ['Juzgado: 2']);
  });

  test('empty untouched folder branches are pruned when files move out, while edited or missing-file ones stay', async () => {
    add('Old/Branch/Sub/1.txt');
    add('Described/2.txt');
    add('Renamed/3.txt');
    add('Deleted/4.txt');
    await sweep();

    db.exec("UPDATE unit SET notes = 'keep me' WHERE title = 'Described'");
    rename('Renamed', 'Custom title');

    // Move files out of Old/Branch/Sub, Described, and Renamed; delete Deleted/4.txt.
    rmSync(join(root, 'Old'), { recursive: true, force: true });
    rmSync(join(root, 'Described'), { recursive: true, force: true });
    rmSync(join(root, 'Renamed'), { recursive: true, force: true });
    rmSync(join(root, 'Deleted'), { recursive: true, force: true });
    mkdirSync(join(root, 'New'), { recursive: true });
    writeFileSync(join(root, 'New/1.txt'), 'Old/Branch/Sub/1.txt');
    writeFileSync(join(root, 'New/2.txt'), 'Described/2.txt');
    writeFileSync(join(root, 'New/3.txt'), 'Renamed/3.txt');
    await sweep();

    // Old > Branch > Sub vanished completely; Custom title, Described, and Deleted (present = 0) stayed.
    assert.deepEqual(scheme(), [
      'Custom title: 0',
      'Deleted: 1',
      'Described: 0',
      'New: 3',
    ]);
  });
});

describe('a database from before the folders were written down', () => {
  const upgrade = () => {
    db.exec("UPDATE unit SET folder = NULL; DELETE FROM setting WHERE key = 'unit_folders'");
    db.close();
    db = openDb(join(dir, 'regesta.db'));
  };

  test('has them worked out, even for what was renamed', async () => {
    for (const p of ['A/B/1.txt', 'A/C/2.txt', 'D/3.txt', 'E/F/4.txt']) add(p);
    await sweep();
    rename('B', 'B renamed');
    rename('D', 'D renamed');
    rename('E', 'E renamed');
    const before = scheme();
    upgrade();

    for (const p of ['A/B/5.txt', 'A/C/6.txt', 'D/7.txt', 'E/F/8.txt', 'E/9.txt']) add(p);
    await sweep();
    assert.equal(scheme().length, before.length, scheme().join('\n'));
    assert.ok(scheme().includes('A > B renamed: 2'));
    assert.ok(scheme().includes('E renamed > F: 2'));
    assert.ok(scheme().includes('E renamed: 1'));
  });

  test('a folder whose documents were sorted by hand is not guessed at', async () => {
    for (const p of ['Scans/1.txt', 'Scans/2.txt']) add(p);
    await sweep();
    db.exec(`INSERT INTO unit (id, level, title) VALUES (90, 'fonds', 'X'), (91, 'fonds', 'Y');
      UPDATE document SET unit_id = 90 WHERE name = '1.txt';
      UPDATE document SET unit_id = 91 WHERE name = '2.txt';
      DELETE FROM unit WHERE title = 'Scans';`);
    upgrade();
    add('Scans/3.txt');
    await sweep();
    assert.deepEqual(scheme(), ['Scans: 1', 'X: 1', 'Y: 1']);
  });
});
