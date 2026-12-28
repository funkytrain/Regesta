import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, type DB } from '../src/server/db.ts';
import { matchKey } from '../src/indexer/filename-parser.ts';
import type { GrampsReader } from '../src/server/gramps.ts';

/** Correcting and merging the people who are recorded only here. */

let db: DB;
let app: FastifyInstance;

/** 1 and 2 are local, 3 is of the tree, 4 is local with nothing linked. */
beforeEach(() => {
  db = openDb(':memory:');
  db.exec(`
    INSERT INTO document (id, path, name, hash, bytes, present) VALUES
      (1, 'a', 'a', 'a', 1, 1), (2, 'b', 'b', 'b', 1, 1), (3, 'c', 'c', 'c', 1, 0);
    INSERT INTO entry (id, document_id) VALUES (1, 1), (2, 2);
    INSERT INTO person (id, gramps_id, name, match_key, notes) VALUES
      (1, NULL, 'Bruno Tormo', 'BRUNO TORMO', 'one'), (2, NULL, 'Bruno Tormo Salcedo', 'BRUNO TORMO SALCEDO', 'two'),
      (3, 'I1', 'Casilda Quevedo', 'CASILDA QUEVEDO', NULL), (4, NULL, 'Nadie', 'NADIE', NULL);
    INSERT INTO name_variant (person_id, spelling) VALUES (1, 'Brunno Tormo'), (1, 'Bruno Tormo Salcedo');
    INSERT INTO document_person (document_id, person_id) VALUES (1, 1), (1, 2), (3, 1), (2, 3);
    INSERT INTO link (person_id, entry_id, role, certainty, notes) VALUES
      (1, 1, 'witness', 'certain', 'signs'), (2, 1, 'witness', 'uncertain', 'faded'),
      (1, 2, 'father', 'probable', NULL);`);
  const tree: Record<string, object> = {
    I1: { gramps_id: 'I1', name: 'Casilda', surname: 'Quevedo' },
    I2: { gramps_id: 'I2', name: 'Bruno', surname: 'Tormo Salcedo' },
  };
  app = Fastify({ logger: false });
  registerApi(app, {
    db, thumbnailDir: '.', gramps: { person: (id: string) => tree[id] ?? null } as unknown as GrampsReader,
  });
});
afterEach(async () => {
  await app.close();
  db.close();
});

const send = async (method: 'POST' | 'PUT', url: string, payload: object) => {
  const r = await app.inject({ method, url, payload });
  return { status: r.statusCode, body: r.json() };
};
const merge = (payload: object) => send('POST', '/api/people/merge', payload);
const rows = (sql: string) => (db.prepare(sql).all() as object[]).map((r) => ({ ...r }));
const found = (word: string) =>
  rows(`SELECT rowid AS id FROM search WHERE search MATCH '${word}' ORDER BY rowid`).map((r) => (r as { id: number }).id);

test('the list has everyone linked, and the local ones who no longer are', async () => {
  const list = (await app.inject({ url: '/api/people/list' })).json();
  assert.deepEqual(
    list.map((p: { id: number; documents: number; uses: number }) => [p.id, p.documents, p.uses]),
    [[1, 2, 3], [2, 1, 1], [3, 1, 1], [4, 0, 0]],
  );
  assert.deepEqual(list[0].spellings, ['Brunno Tormo', 'Bruno Tormo Salcedo']);
});

describe('renaming', () => {
  test('reaches every document, and the search', async () => {
    const r = await send('PUT', '/api/person/1', { name: ' Bruno Tormo Vidal ' });
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'Bruno Tormo Vidal');
    assert.deepEqual(found('vidal'), [1, 2, 3]);
    assert.deepEqual(rows('SELECT match_key FROM person WHERE id = 1'), [{ match_key: matchKey('Bruno Tormo Vidal') }]);
  });

  test('an accent alone can be corrected', async () => {
    assert.equal((await send('PUT', '/api/person/1', { name: 'Bruno Tórmo' })).body.name, 'Bruno Tórmo');
  });

  test('a name that is taken is refused, saying whose it is', async () => {
    const r = await send('PUT', '/api/person/1', { name: 'BRUNO TORMO SALCEDO' });
    assert.equal(r.status, 409);
    assert.deepEqual(r.body.exists, { id: 2, name: 'Bruno Tormo Salcedo' });
    // Someone of the tree by that name is not known to be the same.
    assert.equal((await send('PUT', '/api/person/1', { name: 'Casilda Quevedo' })).status, 200);
  });

  test('neither those of the tree, nor nobody, nor to nothing', async () => {
    assert.equal((await send('PUT', '/api/person/3', { name: 'X' })).status, 409);
    assert.equal((await send('PUT', '/api/person/99', { name: 'X' })).status, 404);
    assert.equal((await send('PUT', '/api/person/1', { name: '  ' })).status, 400);
  });
});

describe('merging', () => {
  test('two local people: nothing is lost and nothing is repeated', async () => {
    assert.equal((await merge({ from: [1], into: 2 })).body.id, 2);
    assert.deepEqual(rows('SELECT document_id, person_id FROM document_person ORDER BY 1, 2'), [
      { document_id: 1, person_id: 2 }, { document_id: 2, person_id: 3 }, { document_id: 3, person_id: 2 },
    ]);
    assert.deepEqual(rows('SELECT person_id, entry_id, role, certainty, notes FROM link ORDER BY entry_id'), [
      { person_id: 2, entry_id: 1, role: 'witness', certainty: 'certain', notes: 'faded\nsigns' },
      { person_id: 2, entry_id: 2, role: 'father', certainty: 'probable', notes: null },
    ]);
    // Its own name is not one of its other spellings.
    assert.deepEqual(rows('SELECT person_id, spelling FROM name_variant ORDER BY spelling'), [
      { person_id: 2, spelling: 'Brunno Tormo' }, { person_id: 2, spelling: 'Bruno Tormo' },
    ]);
    assert.deepEqual(rows('SELECT id, notes FROM person WHERE id IN (1, 2)'), [{ id: 2, notes: 'two\none' }]);
    assert.deepEqual(found('salcedo'), [1, 2, 3]);
  });

  test('into someone of the tree, linked already or not', async () => {
    assert.equal((await merge({ from: [1], gramps_id: 'I1' })).body.id, 3);
    const r = await merge({ from: [2, 4], gramps_id: 'I2' });
    assert.equal(r.body.gramps_id, 'I2');
    assert.equal(r.body.name, 'Bruno Tormo Salcedo');
    assert.deepEqual(rows('SELECT id FROM person WHERE gramps_id IS NULL'), []);
    assert.deepEqual(rows(`SELECT document_id FROM document_person WHERE person_id = ${r.body.id}`), [{ document_id: 1 }]);
  });

  test('what cannot be merged changes nothing', async () => {
    for (const [payload, status] of [
      [{ from: [3], into: 1 }, 409], [{ from: [1], into: 1 }, 400], [{ from: [], into: 1 }, 400],
      [{ from: [1, 99], into: 2 }, 400], [{ from: [1] }, 400], [{ from: 1, into: 2 }, 400],
      [{ from: [1], gramps_id: 'I99' }, 404],
    ] as const) {
      assert.equal((await merge(payload)).status, status, JSON.stringify(payload));
    }
    assert.equal(rows('SELECT id FROM person').length, 4);
  });
});

test('only the local ones with nothing linked are deleted', async () => {
  for (const id of [1, 3]) assert.equal((await send('POST', '/api/people/delete', { people: [4, id] })).status, 409);
  assert.equal(rows('SELECT id FROM person').length, 4);
  assert.deepEqual((await send('POST', '/api/people/delete', { people: [4] })).body, { deleted: 1 });
});
