import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { openDb } from '../src/server/db.ts';
import { GrampsReader } from '../src/server/gramps.ts';

/**
 * Gramps stores event types and roles as numbers. Read with the wrong table,
 * a divorce was listed as a marriage record still to be found and a witness
 * was shown as a godfather. The numbers here are written out on purpose, as
 * they are in the Gramps source: taking them from the code would test nothing.
 */

let dir: string;
let reader: GrampsReader;

const TYPES: Array<[number, string, string]> = [
  [1, '', 'Marriage'],
  [7, '', 'Divorce'],
  [12, '', 'Birth'],
  [13, '', 'Death'],
  [15, '', 'Baptism'],
  [24, '', 'Cremation'],
  [44, '', 'Will'],
  [0, 'Padrón', 'Padrón'],
];

const PEOPLE: Array<[string, number, string]> = [
  ['Novia', 5, 'Bride'],
  ['Novio', 6, 'Groom'],
  ['Testigo', 7, 'Witness'],
  ['Familia', 8, 'Family'],
  ['Padrino', 10, 'Godparent'],
];

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-types-'));
  const path = join(dir, 'tree.db');
  const bd = new DatabaseSync(path);
  bd.exec(`
    CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT);
    CREATE TABLE event  (handle TEXT, gramps_id TEXT, json_data TEXT);
  `);
  for (const [value, string] of TYPES) {
    bd.prepare('INSERT INTO event VALUES (?, ?, ?)').run(
      `ev${value}-`,
      `E${value}`,
      JSON.stringify({ type: { value, string }, date: { dateval: [0, 0, 1850, false] } }),
    );
  }
  const person = bd.prepare('INSERT INTO person VALUES (?, ?, ?, ?, ?)');
  person.run('h-all', 'I1', 'Juan', 'Gil', JSON.stringify({
    event_ref_list: TYPES.map(([v]) => ({ ref: `ev${v}-`, role: { value: 1, string: '' } })),
  }));
  for (const [name, value] of PEOPLE) {
    person.run(`h-${name}`, `I-${name}`, name, '', JSON.stringify({
      event_ref_list: [{ ref: 'ev1-', role: { value, string: '' } }],
    }));
  }
  person.run('h-nobody', 'I9', 'Sin', 'Fechas', JSON.stringify({ event_ref_list: [] }));
  bd.close();
  reader = new GrampsReader(path);
});

after(() => {
  reader.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Gramps codes', () => {
  test('event types are read as Gramps writes them', () => {
    for (const [value, , expected] of TYPES) {
      assert.equal(reader.event(`ev${value}-`)?.type, expected);
    }
  });

  test('so are the roles of whoever takes part', () => {
    const roles = new Map(reader.event('ev1-')!.participants.map((p) => [p.name, p.role]));
    for (const [name, , expected] of PEOPLE) assert.equal(roles.get(name), expected, name);
  });

  test('people with no events are known too', () => {
    assert.ok(reader.people().some((p) => p.gramps_id === 'I9' && p.name === 'Sin Fechas'));
  });

  test('what is missing asks for the marriage, never for the divorce', async () => {
    const db = openDb(join(dir, 'data', 'regesta.db'));
    const app = Fastify({ logger: false });
    registerApi(app, { db, thumbnailDir: dir, gramps: reader });

    const { gaps } = (await app.inject({ url: '/api/gaps' })).json() as {
      gaps: Array<{ event_id: string; person_id: string; expected_record: string }>;
    };
    const mine = gaps.filter((g) => g.person_id === 'I1');
    assert.deepEqual(
      mine.map((g) => `${g.event_id} ${g.expected_record}`).sort(),
      ['E1 marriage', 'E12 baptism', 'E13 burial'],
      'a birth and a baptism of one year are one fact',
    );

    await app.close();
    db.close();
  });
});
