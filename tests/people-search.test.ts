import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb, type DB } from '../src/server/db.ts';
import { ensurePerson } from '../src/server/people.ts';
import { GrampsReader } from '../src/server/gramps.ts';
import { MatchIndex } from '../src/server/matching.ts';
import { nameSearch } from '../src/server/name-search.ts';
import { loadProfileFrom, profilesDir, setProfile } from '../src/indexer/profile.ts';

/**
 * Looking for a person to link. The same one is written with and without the
 * connector between surnames, and Gramps keeps in its `surname` column only the
 * first of the surnames entered apart.
 */

let dir: string;
let db: DB;
let app: FastifyInstance;
let reader: GrampsReader;

interface Part { surname: string; prefix?: string; connector?: string }

/** A tree as Gramps 6 writes it: the column holds the first surname alone. */
function build(path: string): void {
  const tree = new DatabaseSync(path);
  tree.exec(`
    CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT);
    CREATE TABLE family (handle TEXT, gramps_id TEXT, json_data TEXT);
    CREATE TABLE event  (handle TEXT, gramps_id TEXT, json_data TEXT);
  `);
  const add = (handle: string, id: string, given: string, parts: Part[], events: string[] = []) =>
    tree.prepare('INSERT INTO person VALUES (?, ?, ?, ?, ?)').run(
      handle, id, given, parts[0]!.surname,
      JSON.stringify({
        primary_name: {
          first_name: given,
          surname_list: parts.map((p) => ({ prefix: '', connector: '', ...p })),
        },
        event_ref_list: events.map((ref) => ({ ref })),
      }),
    );

  tree.prepare('INSERT INTO event VALUES (?, ?, ?)').run(
    'h-bap', 'E1', JSON.stringify({ type: { value: 15 }, date: { dateval: [0, 0, 1698, false] } }),
  );
  add('h-roque', 'I1', 'Roque', [{ surname: 'Urrutia i Salcedo' }]);
  add('h-damian', 'I2', 'Damian', [{ surname: 'Valdivia', connector: 'i' }, { surname: 'Balaguer' }], ['h-bap']);
  add('h-casilda', 'I3', 'Casilda', [{ surname: 'Quevedo', prefix: 'de' }, { surname: 'Tormo' }]);
  add('h-brigida', 'I4', 'Brigida', [{ surname: 'Monreal', connector: '-' }, { surname: 'Tormo' }]);
  tree.prepare('INSERT INTO family VALUES (?, ?, ?)').run(
    'h-fam', 'F1', JSON.stringify({ father_handle: 'h-roque', child_ref_list: [{ ref: 'h-damian' }] }),
  );
  tree.close();
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-people-'));
  const path = join(dir, 'sqlite.db');
  build(path);
  reader = new GrampsReader(path);
  db = openDb(join(dir, 'regesta.db'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: dir, gramps: reader });
  ensurePerson(db, 'Leocadia Cabañas y Monreal', null);
  ensurePerson(db, 'Ysabel Balaguer', null);
});

after(async () => {
  await app.close();
  reader.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = async (url: string) => (await app.inject({ url })).json();
const names = (people: Array<{ name: string; surname?: string }>) =>
  people.map((p) => [p.name, p.surname].filter(Boolean).join(' '));
const inTree = async (q: string) => names(await get(`/api/gramps/people?q=${encodeURIComponent(q)}`));
const local = async (q: string) => names(await get(`/api/people?q=${encodeURIComponent(q)}`));

describe('searching the tree', () => {
  test('with or without the connector between surnames', async () => {
    for (const q of ['Roque Urrutia i Salcedo', 'Roque Urrutia Salcedo', 'roque urrutia y salcedo', 'Roque Salcedo']) {
      assert.deepEqual(await inTree(q), ['Roque Urrutia i Salcedo'], q);
    }
    assert.deepEqual(await inTree('Roque Urrutia Balaguer'), []);
  });

  test('every surname is shown and found, as Gramps writes them', async () => {
    assert.deepEqual(await inTree('Damian Valdivia Balaguer'), ['Damian Valdivia i Balaguer']);
    assert.deepEqual(await inTree('Balaguer'), ['Damian Valdivia i Balaguer']);
    assert.deepEqual(await inTree('Casilda Tormo'), ['Casilda de Quevedo Tormo']);
    assert.deepEqual(await inTree('Brigida Monreal Tormo'), ['Brigida Monreal-Tormo']);
    assert.equal(reader.person('I2')!.surname, 'Valdivia i Balaguer');
    assert.ok(reader.people().some((p) => p.name === 'Damian Valdivia i Balaguer' && p.short === 'Damian Valdivia'));
  });

  test('a portrait tells a person from their namesakes', async () => {
    const portrait = await get('/api/gramps/person/I2/portrait');
    assert.deepEqual(portrait.parents, ['Roque Urrutia i Salcedo']);
    assert.deepEqual(portrait.events.map((e: { type: string }) => e.type), ['Baptism']);
    assert.equal((await app.inject({ url: '/api/gramps/person/I99/portrait' })).statusCode, 404);
  });
});

describe('searching the people recorded here', () => {
  test('with or without the connector, and by old spellings', async () => {
    assert.deepEqual(await local('Leocadia Cabañas Monreal'), ['Leocadia Cabañas y Monreal']);
    assert.deepEqual(await local('Leocadia Cabañas i Monreal'), ['Leocadia Cabañas y Monreal']);
    assert.deepEqual(await local('Isabel Balaguer'), ['Ysabel Balaguer']);
  });
});

describe('matching documents against the tree', () => {
  test('a document naming the first surname alone still finds the person', () => {
    const index = new MatchIndex(reader);
    const dated = index.for('Damian Valdivia', 1698, 'baptism');
    assert.deepEqual(dated.map((c) => [c.gramps_id, c.certainty]), [['I2', 'probable']]);
    assert.equal(index.for('Damian Valdivia i Balaguer', 1698, 'baptism')[0]!.certainty, 'certain');
    // Undated in the tree: found by the whole name or the first surname.
    for (const name of ['Casilda Quevedo', 'Casilda de Quevedo Tormo']) {
      assert.deepEqual(index.for(name, 1700).map((c) => c.gramps_id), ['I3'], name);
    }
  });
});

describe('an English archive', () => {
  after(() => setProfile(null));

  test('words are found in any order, and no letter is a connector', () => {
    setProfile(loadProfileFrom(join(profilesDir(), 'en-parish.json')));
    assert.equal(nameSearch('Mary Smith')('Mary Ann Smith'), 1);
    assert.equal(nameSearch('Mary Ann')('Mary Ann Smith'), 0);
    assert.equal(nameSearch('John E Smith')('John Smith'), null);
  });
});
