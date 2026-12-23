import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { index } from '../src/indexer/indexer.ts';
import { registerApi } from '../src/server/api.ts';
import { openDb, type DB } from '../src/server/db.ts';

/** A thumbnail shows what the file holds now, not what it held. */

let dir: string;
let root: string;
let db: DB;
let app: FastifyInstance;

const picture = (background: string) =>
  sharp({ create: { width: 30, height: 20, channels: 3, background } }).png().toBuffer();
const sweep = (thumbnails = true) => index(db, { root, thumbnailDir: join(dir, 't'), thumbnails });
const doc = (name: string) =>
  db.prepare('SELECT id, hash, thumbnail FROM document WHERE name = ?').get(name) as
    { id: number; hash: string; thumbnail: string | null };
/** What the browser does with the first page of a PDF that has none. */
const send = async (id: number, background: string) => {
  const image = `data:image/png;base64,${(await picture(background)).toString('base64')}`;
  return (await app.inject({ method: 'POST', url: `/api/pdf-thumbnail/${id}`, payload: { image } })).json();
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-thumbs-'));
  root = join(dir, 'archive');
  mkdirSync(root);
  db = openDb(join(dir, 'regesta.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: join(dir, 't'), gramps: null });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('the thumbnail of a file that changes', () => {
  test('of a PDF is made again', async () => {
    writeFileSync(join(root, 'a.pdf'), 'first version');
    await sweep();
    const { id } = doc('a.pdf');
    const first = (await send(id, 'red')).path;
    assert.equal(doc('a.pdf').thumbnail, first);

    writeFileSync(join(root, 'a.pdf'), 'second version, longer');
    await sweep();
    assert.equal(doc('a.pdf').id, id);
    assert.equal(doc('a.pdf').thumbnail, null, 'so that the browser makes it');
    const second = await send(id, 'blue');
    assert.notEqual(second.path, first);
    assert.equal(doc('a.pdf').thumbnail, second.path);
  });

  test('of an image is not the old one, even without making them', async () => {
    writeFileSync(join(root, 'a.png'), await picture('red'));
    await sweep();
    const first = doc('a.png').thumbnail;
    assert.ok(first);
    writeFileSync(join(root, 'a.png'), Buffer.concat([await picture('blue'), Buffer.from('more')]));
    await sweep(false);
    assert.equal(doc('a.png').thumbnail, null);
  });

  test('is kept if only the date of the file changes', async () => {
    writeFileSync(join(root, 'a.pdf'), 'the same');
    await sweep();
    const { path } = await send(doc('a.pdf').id, 'red');
    db.exec("UPDATE document SET mtime = '2001-01-01T00:00:00.000Z'");
    await sweep();
    assert.equal(doc('a.pdf').thumbnail, path);
  });

  test('left behind by an earlier version is forgotten in the next sweep', async () => {
    for (const n of ['a.pdf', 'b.pdf']) writeFileSync(join(root, n), n);
    await sweep();
    const good = (await send(doc('b.pdf').id, 'red')).path;
    db.exec("UPDATE document SET thumbnail = '00/0000.webp' WHERE name = 'a.pdf'");
    await sweep();
    assert.equal(doc('a.pdf').thumbnail, null);
    assert.equal(doc('b.pdf').thumbnail, good);
    assert.ok(readFileSync(join(dir, 't', good)).length > 0);
  });
});
