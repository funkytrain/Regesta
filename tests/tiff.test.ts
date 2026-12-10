import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { openDb, writeSetting, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';

/** No browser but Safari shows a TIFF: the viewer stayed blank. */

let dir: string;
let db: DB;
let app: FastifyInstance;

function add(name: string, data: Buffer): number {
  writeFileSync(join(dir, 'archive', name), data);
  return Number(
    db
      .prepare('INSERT INTO document (path, name, extension, bytes, hash) VALUES (?, ?, ?, ?, ?)')
      .run(name, name, name.slice(name.lastIndexOf('.')), data.length, `hash-${name}`).lastInsertRowid,
  );
}
const grey = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#987' } });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-tiff-'));
  mkdirSync(join(dir, 'archive'));
  db = openDb(join(dir, 'regesta.db'));
  writeSetting(db, 'document_root', join(dir, 'archive'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: dir, gramps: null });
  await app.ready();
});

after(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('showing a TIFF', () => {
  test('a photograph comes as JPEG, the right way up', async () => {
    const id = add('photo.tif', await grey(60, 40).withMetadata({ orientation: 6 }).tiff().toBuffer());
    const r = await app.inject({ url: `/image/${id}` });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers['content-type'], 'image/jpeg');
    const { format, width, height } = await sharp(r.rawPayload).metadata();
    assert.deepEqual({ format, width, height }, { format: 'jpeg', width: 40, height: 60 });

    // The second time it is enough to know that it has not changed.
    const again = await app.inject({
      url: `/image/${id}`, headers: { 'if-none-match': String(r.headers.etag) },
    });
    assert.equal(again.statusCode, 304);
  });

  test('a microfilm in pure black and white keeps its edges', async () => {
    const id = add('film.TIFF', await grey(64, 64).toColourspace('b-w').tiff({ bitdepth: 1 }).toBuffer());
    const r = await app.inject({ url: `/image/${id}` });
    assert.equal(r.headers['content-type'], 'image/png');
  });

  test('one that cannot be read says so', async () => {
    const id = add('broken.tif', Buffer.from('not an image'));
    const r = await app.inject({ url: `/image/${id}` });
    assert.equal(r.statusCode, 422);
    assert.equal(r.headers.etag, undefined);
    assert.equal((await app.inject({ url: `/api/document/${id}` })).json().image_pages, 1);
  });

  test('only for TIFF, and only what is in the catalogue', async () => {
    const id = add('photo.jpg', await grey(10, 10).jpeg().toBuffer());
    assert.equal((await app.inject({ url: `/image/${id}` })).statusCode, 415);
    assert.equal((await app.inject({ url: '/image/999' })).statusCode, 404);
  });
});
