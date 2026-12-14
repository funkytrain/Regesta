import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { openDb, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';

/** Putting in order the places and provenances that piled up while describing. */

let app: FastifyInstance;
let db: DB;

beforeEach(async () => {
  db = openDb(':memory:');
  for (const id of [1, 2, 3, 4]) {
    db.prepare('INSERT INTO document (id, path, name, bytes, hash) VALUES (?, ?, ?, 1, ?)').run(
      id, `${id}.jpg`, `${id}.jpg`, `h${id}`,
    );
  }
  app = Fastify();
  registerApi(app, { db, thumbnailDir: '.', gramps: null });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) {
  const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { code: r.statusCode, data: r.json() };
}
const inDescription = (document: number, place: string) =>
  call('PUT', `/api/description/${document}`, { place });
async function inEntry(document: number, place: string): Promise<number> {
  const { data } = await call('POST', `/api/entries/${document}`, { crop: { x: 0, y: 0, w: 0.5, h: 0.5 } });
  await call('PUT', `/api/entry/${data.id}`, { place });
  return data.id;
}
/** The list, as 'Name: documents'. */
const places = async () =>
  (await call('GET', '/api/places/list')).data.map((p: any) => `${p.name}: ${p.documents}`);
const found = async (q: string) =>
  (await call('GET', `/api/search?q=${encodeURIComponent(q)}`)).data.results.map((d: any) => d.id).sort();
const placeRows = () => db.prepare('SELECT name FROM place ORDER BY name').all().map((p: any) => p.name);

describe('the list of places', () => {
  test('those of descriptions and entries are the same list', async () => {
    await inDescription(1, 'ayora');
    await inEntry(2, 'Ayora');
    await inEntry(2, 'Utiel');
    assert.deepEqual(await places(), ['Ayora: 2', 'Utiel: 1']);
  });

  test('a place half typed leaves nothing behind', async () => {
    const entry = await inEntry(1, 'Ay');
    for (const place of ['Ayo', 'Ayor', 'Ayora']) await call('PUT', `/api/entry/${entry}`, { place });
    assert.deepEqual(placeRows(), ['Ayora']);
    // One with something said about it stays.
    await call('PUT', '/api/places/list', { name: 'Ayora', province: 'Valencia' });
    await call('PUT', `/api/entry/${entry}`, { place: 'Utiel' });
    assert.deepEqual(placeRows(), ['Ayora', 'Utiel']);
  });

  test('names with no letters to compare are not all the same place', async () => {
    await inEntry(1, '京都');
    await inEntry(2, '大阪');
    assert.equal((await places()).length, 2);
  });
});

describe('merging places', () => {
  test('descriptions and entries all end up with the one chosen', async () => {
    await inDescription(1, 'Villa de Ayora');
    await inEntry(2, 'Villa de Ayora');
    await inDescription(3, 'Ayora');
    await inEntry(4, 'Hayora');
    const r = await call('POST', '/api/places/join', { from: ['Villa de Ayora', 'Hayora'], into: 'Ayora' });
    assert.equal(r.code, 200);
    assert.deepEqual(await places(), ['Ayora: 4']);
    assert.deepEqual(r.data.spellings, ['Hayora', 'Villa de Ayora']);
    // Whoever types the old spelling is sent to the same place.
    await inEntry(1, 'Villa de Ayora');
    assert.deepEqual(placeRows(), ['Ayora']);
  });

  test('what was known about each is kept', async () => {
    await inEntry(1, 'Ayora');
    await inEntry(2, 'Teresa');
    await call('PUT', '/api/places/list', { name: 'Ayora', province: 'Valencia', notes: 'one' });
    await call('PUT', '/api/places/list', { name: 'Teresa', province: 'Alicante', country: 'Spain', notes: 'two' });
    const { data } = await call('POST', '/api/places/join', { from: ['Teresa'], into: 'Ayora' });
    assert.equal(data.province, 'Valencia');
    assert.equal(data.country, 'Spain');
    assert.equal(data.notes, 'one\ntwo');
  });

  test('the search finds them by the new name', async () => {
    await inDescription(1, 'Teresa de Cofrentes');
    await inEntry(2, 'Teresa de Cofrentes');
    await inDescription(3, 'Zarra');
    await call('POST', '/api/places/join', { from: ['Teresa de Cofrentes'], into: 'Zarra' });
    assert.deepEqual(await found('zarra'), [1, 2, 3]);
    assert.deepEqual(await found('cofrentes'), []);
  });

  test('a place is not merged with itself or with one that does not exist', async () => {
    await inDescription(1, 'Ayora');
    for (const body of [{ from: ['ayora'], into: 'Ayora' }, { from: ['Utiel'], into: 'Ayora' }, { from: [], into: 'Ayora' }]) {
      assert.equal((await call('POST', '/api/places/join', body)).code, 400);
    }
  });
});

describe('editing a place', () => {
  test('a new name reaches everything that mentions it', async () => {
    await inDescription(1, 'Allora');
    await inEntry(2, 'ALLORA');
    const r = await call('PUT', '/api/places/list', { name: 'Allora', new_name: 'Ayora', province: 'Valencia' });
    assert.equal(r.data.province, 'Valencia');
    assert.deepEqual(await places(), ['Ayora: 2']);
    assert.deepEqual(await found('ayora'), [1, 2]);
  });

  test('taking the name of another has to be asked for as a merge', async () => {
    await inDescription(1, 'Allora');
    await inDescription(2, 'Ayora');
    const r = await call('PUT', '/api/places/list', { name: 'Allora', new_name: 'AYORA' });
    assert.equal(r.code, 409);
    assert.equal(r.data.exists, true);
    assert.deepEqual(await places(), ['Allora: 1', 'Ayora: 1']);
  });

  test('one that only a description mentions can have details too', async () => {
    await inDescription(1, 'Ayora');
    await call('PUT', '/api/places/list', { name: 'Ayora', type: 'municipality' });
    const { data } = await call('GET', '/api/places/list');
    assert.deepEqual([data.length, data[0].type, data[0].documents], [1, 'municipality', 1]);
  });
});

describe('deleting places', () => {
  test('only those nothing mentions', async () => {
    await inDescription(1, 'Ayora');
    await call('POST', '/api/places', { name: 'Utiel' });
    assert.equal((await call('POST', '/api/places/delete', { names: ['Utiel', 'Ayora'] })).code, 409);
    assert.equal((await places()).length, 2);
    await call('POST', '/api/places/delete', { names: ['Utiel'] });
    assert.deepEqual(await places(), ['Ayora: 1']);
  });

  test('one mentioned by a document whose file is missing is in use', async () => {
    await inDescription(1, 'Ayora');
    db.exec('UPDATE document SET present = 0');
    const { data } = await call('GET', '/api/places/list');
    assert.deepEqual([data[0].documents, data[0].uses], [0, 1]);
    assert.equal((await call('POST', '/api/places/delete', { names: ['Ayora'] })).code, 409);
  });
});

describe('provenances', () => {
  const create = async (name: string, more = {}) =>
    (await call('POST', '/api/provenances', { name, ...more })).data.id as number;
  const of = (document: number) =>
    (db.prepare('SELECT provenance_id AS id FROM description WHERE document_id = ?').get(document) as any)?.id;
  const assign = (document: number, provenance: number) =>
    call('POST', '/api/provenances/assign', { documents: [document], provenance });

  test('their details can be corrected', async () => {
    const id = await create('Archive');
    const r = await call('PUT', `/api/provenance/${id}`, {
      name: 'Diocesan Archive', consulted_on: '2024-07', acquisition: 'own_photo', url: '',
    });
    assert.equal(r.data.name, 'Diocesan Archive');
    assert.equal(r.data.acquisition, 'own_photo');
    assert.equal(r.data.url, null);
    assert.equal((await call('PUT', `/api/provenance/${id}`, { name: ' ' })).code, 400);
    assert.equal((await call('PUT', `/api/provenance/${id}`, { acquisition: 'stolen' })).code, 400);
    assert.equal((await call('PUT', '/api/provenance/99', { name: 'x' })).code, 404);
  });

  test('merging moves the documents and keeps the details', async () => {
    const [a, b] = [await create('One', { notes: 'n1' }), await create('Two', { source_archive: 'ADV', notes: 'n2' })];
    await assign(1, a);
    await assign(2, b);
    const r = await call('POST', '/api/provenances/merge', { from: [b], into: a });
    assert.deepEqual([r.data.source_archive, r.data.notes], ['ADV', 'n1\nn2']);
    assert.deepEqual([of(1), of(2)], [a, a]);
    assert.equal((await call('GET', '/api/provenances')).data.length, 1);
    assert.equal((await call('POST', '/api/provenances/merge', { from: [a], into: a })).code, 400);
  });

  test('deleting one leaves its documents without it', async () => {
    const id = await create('One');
    await assign(1, id);
    await call('DELETE', `/api/provenance/${id}`);
    assert.equal(of(1), null);
    assert.equal((await call('DELETE', `/api/provenance/${id}`)).code, 404);
  });
});
