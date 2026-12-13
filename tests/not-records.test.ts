import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { titleFromFileName } from '../src/server/effective.ts';

/**
 * Not everything in an archive is a record: books, press clippings, family
 * photographs. Saying what such a document is settles its review as «not a
 * record», and its file name stops being read as the people it is about.
 */

let app: FastifyInstance;
let db: DatabaseSync;

before(async () => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: '/tmp/unused', gramps: null });
  await app.ready();
});

after(async () => {
  await app.close();
  db.close();
});

/** A document with its pending suggestion, as the indexer leaves it. */
function indexed(name: string, person: string, type = 'baptism'): number {
  const id = Number(
    db
      .prepare('INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, ?, ?, 1)')
      .run(`folder/${name}`, name, 100, `h-${name}`).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO suggestion (document_id, record_type, name, place, year, confidence, status)
     VALUES (?, ?, ?, 'Villanueva', 1902, 0.5, 'pending')`,
  ).run(id, type, person);
  return id;
}

const statusOf = (id: number) =>
  (db.prepare('SELECT status FROM suggestion WHERE document_id = ?').get(id) as { status: string }).status;

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });
const save = (id: number, payload: unknown) =>
  app.inject({ method: 'PUT', url: `/api/description/${id}`, payload: payload as object });
const documentOf = async (id: number) =>
  (await app.inject({ method: 'GET', url: `/api/document/${id}` })).json();

describe('a document that is not a record', () => {
  test('dismissed as a book, it takes that type and its file name as title', async () => {
    const id = indexed('Historia de la parroquia 1902.pdf', 'HISTORIA PARROQUIA');
    const r = await post('/api/review/dismiss', { documents: [id], record_type: 'book' });
    assert.equal(r.statusCode, 200);

    assert.equal(statusOf(id), 'rejected');
    const d = await documentOf(id);
    assert.equal(d.record_type, 'book');
    assert.equal(d.description.title, 'Historia de la parroquia 1902');
    // The name is a title, not someone; nor is the town in it a place of an act.
    assert.equal(d.person, null);
    assert.equal(d.place, null);
    // The year it carries is still its year.
    assert.equal(d.year, 1902);
  });

  test('undoing the dismissal takes the type and the title away again', async () => {
    const id = indexed('Revista local.pdf', 'REVISTA LOCAL');
    await post('/api/review/dismiss', { documents: [id], record_type: 'article' });
    const r = await post('/api/review/undo', { documents: [id] });
    assert.equal(r.statusCode, 200);

    assert.equal(statusOf(id), 'pending');
    const d = await documentOf(id);
    assert.equal(d.description.record_type, null);
    assert.equal(d.description.title, null);
    assert.equal(d.person, 'REVISTA LOCAL');
  });

  test('a title the user wrote is kept', async () => {
    const id = indexed('recorte.pdf', 'RECORTE');
    await save(id, { title: 'Crónica de las fiestas' });
    db.prepare("UPDATE suggestion SET status = 'pending' WHERE document_id = ?").run(id);
    await post('/api/review/dismiss', { documents: [id], record_type: 'press_clipping' });
    assert.equal((await documentOf(id)).description.title, 'Crónica de las fiestas');
  });

  test('only a type of document that is not a record is taken', async () => {
    const id = indexed('otro.pdf', 'OTRO');
    const r = await post('/api/review/dismiss', { documents: [id], record_type: 'baptism' });
    assert.equal(r.statusCode, 400);
    assert.equal(statusOf(id), 'pending');
  });

  test('dismissed with no type, the name read from the file is not its people either', async () => {
    const id = indexed('plano del pueblo.jpg', 'PLANO PUEBLO');
    await post('/api/review/dismiss', { documents: [id] });
    const d = await documentOf(id);
    assert.equal(d.person, null);
    assert.equal(d.record_type, null);
  });
});

describe('describing it by hand', () => {
  test('choosing a type that is not a record settles it as not a record', async () => {
    const id = indexed('foto boda abuelos.jpg', 'BODA ABUELOS', 'marriage');
    await save(id, { record_type: 'photograph' });
    assert.equal(statusOf(id), 'rejected');
  });

  test('clearing its People, or naming who is in it, does not make it a record', async () => {
    const id = indexed('libro de fiestas.pdf', 'LIBRO FIESTAS');
    await save(id, { record_type: 'book' });
    await save(id, { people: '' });
    assert.equal(statusOf(id), 'rejected');
    await save(id, { people: 'Ana Gil · Luis Soto', date: '1950' });
    assert.equal(statusOf(id), 'rejected');
  });

  test('a record accepted by mistake loses what was copied from its name', async () => {
    const id = indexed('Monografia del valle.pdf', 'MONOGRAFIA VALLE');
    await post('/api/review/accept', { documents: [id] });
    assert.equal((await documentOf(id)).description.people, 'MONOGRAFIA VALLE');

    await save(id, { record_type: 'research' });
    assert.equal(statusOf(id), 'rejected');
    const d = await documentOf(id);
    assert.equal(d.description.people, null);
    assert.equal(d.person, null);
  });

  test('choosing a record type for something dismissed makes it a record after all', async () => {
    const id = indexed('partida.jpg', 'ANA GIL');
    await post('/api/review/dismiss', { documents: [id] });
    await save(id, { record_type: 'baptism' });
    assert.equal(statusOf(id), 'accepted');
  });

  test('a batch of PDFs marked as press clippings leaves the queue at once', async () => {
    const ids = [indexed('recorte 1.pdf', 'RECORTE UNO'), indexed('recorte 2.pdf', 'RECORTE DOS')];
    const r = await post('/api/batch/describe', { documents: ids, fields: { record_type: 'press_clipping' } });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(ids.map(statusOf), ['rejected', 'rejected']);
  });

  test('the queue closes as not a record what was described as such before', async () => {
    const id = indexed('carta antigua.pdf', 'CARTA ANTIGUA');
    db.prepare("INSERT INTO description (document_id, record_type) VALUES (?, 'letter')").run(id);
    const queue = (await app.inject({ method: 'GET', url: '/api/review/queue?limit=50' })).json();
    assert.ok(!queue.results.some((r: { id: number }) => r.id === id));
    assert.equal(statusOf(id), 'rejected');
  });
});

describe('a title from the file name', () => {
  test('is the name without its extension', () => {
    assert.equal(titleFromFileName('Historia_de_la_parroquia.pdf'), 'Historia de la parroquia');
    assert.equal(titleFromFileName('Boda de los abuelos 1950.jpg'), 'Boda de los abuelos 1950');
  });

  test('is none for a name given by a camera or a scanner', () => {
    for (const name of ['IMG_2034.jpg', 'DSC00123.JPG', '20190512_123456.jpg', 'IMG_20190512_123456.jpg', 'Scan 3.pdf']) {
      assert.equal(titleFromFileName(name), null, name);
    }
  });
});
