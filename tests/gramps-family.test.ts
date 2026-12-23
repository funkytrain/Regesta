import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrampsReader } from '../src/server/gramps.js';

/**
 * Marriages hang off the family, not off the person. A reader walking only
 * `person.event_ref_list` would find none at all, and with them out go the
 * gaps panel and any matching by year.
 */

let dir: string;
let path: string;

/** Minimal tree: two spouses, their marriage and one personal baptism. */
function construir(path: string): void {
  const bd = new DatabaseSync(path);
  bd.exec(`
    CREATE TABLE person (handle TEXT, gramps_id TEXT, given_name TEXT, surname TEXT, json_data TEXT);
    CREATE TABLE family (handle TEXT, gramps_id TEXT, json_data TEXT);
    CREATE TABLE event  (handle TEXT, gramps_id TEXT, json_data TEXT);
  `);

  const event = (type: number, year: number) =>
    JSON.stringify({ type: { value: type }, date: { dateval: [0, 0, year, false] } });

  bd.prepare('INSERT INTO event VALUES (?, ?, ?)').run('h-boda', 'E1', event(1, 1723));
  bd.prepare('INSERT INTO event VALUES (?, ?, ?)').run('h-baut', 'E2', event(15, 1698));

  bd.prepare('INSERT INTO person VALUES (?, ?, ?, ?, ?)').run(
    'h-fadrique',
    'I1',
    'Fadrique',
    'Lorenzo Royo',
    JSON.stringify({ event_ref_list: [{ ref: 'h-baut' }] }),
  );
  bd.prepare('INSERT INTO person VALUES (?, ?, ?, ?, ?)').run(
    'h-casilda',
    'I2',
    'Casilda',
    'de Beltran',
    JSON.stringify({ event_ref_list: [] }),
  );

  bd.prepare('INSERT INTO family VALUES (?, ?, ?)').run(
    'h-fam',
    'F1',
    JSON.stringify({
      father_handle: 'h-fadrique',
      mother_handle: 'h-casilda',
      event_ref_list: [{ ref: 'h-boda' }],
    }),
  );

  bd.close();
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-gramps-'));
  path = join(dir, 'sqlite.db');
  construir(path);
});

after(() => rmSync(dir, { recursive: true, force: true }));

describe('GrampsReader · events de familia', () => {
  test('the marriage shows up for both spouses', () => {
    const reader = new GrampsReader(path);
    assert.ok(reader.open());

    const bodas = reader.eventsWithPerson().filter((e) => e.event_id === 'E1');
    assert.deepEqual(
      bodas.map((e) => e.person_id).sort(),
      ['I1', 'I2'],
      'el marriage debe atribuirse al padre y a la madre de la familia',
    );
    assert.equal(bodas[0]!.year, 1723);

    reader.close();
  });

  test('personal events still appear exactly once', () => {
    const reader = new GrampsReader(path);
    assert.ok(reader.open());

    const bautismos = reader.eventsWithPerson().filter((e) => e.event_id === 'E2');
    assert.equal(bautismos.length, 1);
    assert.equal(bautismos[0]!.person_id, 'I1');

    reader.close();
  });

  test('the card of a person shows their marriage, with both spouses', () => {
    const reader = new GrampsReader(path);
    const shown = (handle: string) =>
      reader.eventsOfPerson(handle).map(
        (e) => `${e.date} ${e.type}: ${e.participants.map((p) => `${p.name} (${p.role})`).join(', ')}`,
      );
    const wedding = '1723 Marriage: Fadrique Lorenzo Royo (Spouse), Casilda de Beltran (Spouse)';
    assert.deepEqual(shown('h-fadrique'), ['1698 Baptism: Fadrique Lorenzo Royo (Participant)', wedding]);
    assert.deepEqual(shown('h-casilda'), [wedding]);
    reader.close();
  });

  test('the portrait of a person says their events, parents and spouse', () => {
    const copy = join(dir, 'portrait.db');
    construir(copy);
    const bd = new DatabaseSync(copy);
    bd.prepare('INSERT INTO person VALUES (?, ?, ?, ?, ?)').run('h-hijo', 'I3', 'Juan', 'Lorenzo', '{}');
    bd.prepare('UPDATE family SET json_data = ? WHERE handle = ?').run(
      JSON.stringify({
        father_handle: 'h-fadrique',
        mother_handle: 'h-casilda',
        child_ref_list: [{ ref: 'h-hijo' }],
        event_ref_list: [{ ref: 'h-boda' }],
      }),
      'h-fam',
    );
    bd.close();

    const reader = new GrampsReader(copy);
    assert.deepEqual(reader.portrait('I3'), {
      events: [],
      parents: ['Fadrique Lorenzo Royo', 'Casilda de Beltran'],
      spouses: [],
    });
    const fadrique = reader.portrait('I1')!;
    assert.deepEqual(fadrique.spouses, ['Casilda de Beltran']);
    assert.deepEqual(fadrique.events.map((e) => `${e.date} ${e.type}`), ['1698 Baptism', '1723 Marriage']);
    reader.close();
  });

  test('an event listed by the person and by the family appears once', () => {
    const copy = join(dir, 'both.db');
    construir(copy);
    const bd = new DatabaseSync(copy);
    bd.prepare('UPDATE person SET json_data = ? WHERE handle = ?').run(
      JSON.stringify({ event_ref_list: [{ ref: 'h-boda', role: { value: 6 } }] }),
      'h-fadrique',
    );
    bd.close();

    const reader = new GrampsReader(copy);
    const [wedding, ...others] = reader.eventsOfPerson('h-fadrique');
    assert.deepEqual(others, []);
    assert.deepEqual(wedding!.participants.map((p) => p.role), ['Groom', 'Spouse']);
    reader.close();
  });

  test('a family with no recorded spouses does not break the walk', () => {
    const suelta = join(dir, 'suelta.db');
    construir(suelta);
    const bd = new DatabaseSync(suelta);
    bd.prepare('INSERT INTO family VALUES (?, ?, ?)').run(
      'h-huerfana',
      'F2',
      JSON.stringify({ father_handle: null, mother_handle: null, event_ref_list: [{ ref: 'h-boda' }] }),
    );
    bd.close();

    const reader = new GrampsReader(suelta);
    assert.ok(reader.open());
    assert.equal(reader.eventsWithPerson().filter((e) => e.event_id === 'E1').length, 2);
    reader.close();
  });
});
