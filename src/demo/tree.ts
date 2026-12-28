/**
 * The Gramps tree of the demo archive: the same invented families, the way
 * Gramps keeps them, so that what crosses the tree with the documents has
 * something to cross.
 *
 * It holds a little more than the documents prove and a little less than they
 * say, as real trees do: the godfather of one generation is the father-in-law
 * of the next, and nobody has noticed.
 */

import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import { EVENT } from '../server/gramps.js';
import type { DemoLanguage } from './archive.js';

type Fact = [type: number, date: string, elsewhere?: true];

interface Family {
  father?: string;
  mother?: string;
  children: string[];
  married?: string;
}

const { BAPTISM, BURIAL, BIRTH, DEATH } = EVENT;

/** Who they are is the same in both languages; what they are called is not. */
const NAMES: Record<DemoLanguage, { places: [string, string]; people: Record<string, [string, ...string[]]> }> = {
  es: {
    places: ['Valverde', 'Riofrío'],
    people: {
      pedro: ['Pedro', 'Soler'], ana: ['Ana', 'Miró'], juan: ['Juan', 'Soler'], maria: ['María', 'Soler'],
      joan: ['Joan', 'Miró'], isabelR: ['Isabel', 'Roca'], gaspar: ['Gaspar', 'Vidal'],
      isabelV: ['Isabel', 'Vidal'], pedro2: ['Pedro', 'Soler', 'Vidal'], ana2: ['Ana', 'Soler', 'Vidal'],
      tomas: ['Tomás', 'Vidal', 'Roca'], rosa: ['Rosa', 'Soler'], roque: ['Roque', 'Vidal'],
    },
  },
  en: {
    places: ['Marlow Green', 'Ashcombe'],
    people: {
      pedro: ['Peter', 'Marlowe'], ana: ['Anne', 'Hale'], juan: ['John', 'Marlowe'], maria: ['Mary', 'Marlowe'],
      joan: ['John', 'Hale'], isabelR: ['Isabel', 'Rook'], gaspar: ['Gaspard', 'Ward'],
      isabelV: ['Isabel', 'Ward'], pedro2: ['Peter', 'Marlowe', 'Ward'], ana2: ['Anne', 'Marlowe', 'Ward'],
      tomas: ['Thomas', 'Ward', 'Rook'], rosa: ['Rose', 'Marlowe'], roque: ['Roger', 'Ward'],
    },
  },
};

const PEOPLE: Record<string, { gender: 0 | 1; facts: Fact[] }> = {
  pedro: { gender: 1, facts: [[BIRTH, '1572'], [BURIAL, '1640-01-09']] },
  ana: { gender: 0, facts: [[BAPTISM, '1578-05-04'], [BURIAL, '1652']] },
  juan: { gender: 1, facts: [[BAPTISM, '1601-03-02'], [DEATH, '1661']] },
  maria: { gender: 0, facts: [[BAPTISM, '1603']] },
  joan: { gender: 1, facts: [[BIRTH, '1550']] },
  isabelR: { gender: 0, facts: [[BIRTH, '1555']] },
  gaspar: { gender: 1, facts: [[BIRTH, '1570'], [DEATH, '1638']] },
  isabelV: { gender: 0, facts: [[BAPTISM, '1604-09-12']] },
  pedro2: { gender: 1, facts: [[BAPTISM, '1627']] },
  ana2: { gender: 0, facts: [[BAPTISM, '1630']] },
  tomas: { gender: 1, facts: [[BAPTISM, '1632']] },
  // Everything the tree has of her is from another town.
  rosa: { gender: 0, facts: [[BAPTISM, '1788-04-20', true]] },
  roque: { gender: 1, facts: [[BAPTISM, '1799-08-16']] },
};

const FAMILIES: Family[] = [
  { father: 'joan', mother: 'isabelR', children: ['ana'] },
  { father: 'pedro', mother: 'ana', children: ['juan', 'maria'], married: '1599-11-14' },
  { father: 'gaspar', children: ['isabelV'] },
  { father: 'juan', mother: 'isabelV', children: ['pedro2', 'ana2'], married: '1625-06-20' },
];

/** Writes the tree of the demo, as the sqlite.db of Gramps, at `path`. */
export function writeDemoTree(path: string, language: DemoLanguage): void {
  rmSync(path, { force: true });
  const { places, people } = NAMES[language];
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE person (handle TEXT PRIMARY KEY, gramps_id TEXT, given_name TEXT, surname TEXT, gender INTEGER, json_data TEXT);
      CREATE TABLE family (handle TEXT PRIMARY KEY, gramps_id TEXT, json_data TEXT);
      CREATE TABLE event (handle TEXT PRIMARY KEY, gramps_id TEXT, place TEXT, json_data TEXT);
      CREATE TABLE place (handle TEXT PRIMARY KEY, gramps_id TEXT, title TEXT, json_data TEXT);
      BEGIN;`);
    const id = (letter: string, n: number): string => letter + String(n).padStart(4, '0');

    for (const [i, name] of places.entries()) {
      db.prepare('INSERT INTO place VALUES (?, ?, ?, ?)').run(
        `place${i}`, id('P', i), name, JSON.stringify({ title: name, name: { value: name } }),
      );
    }

    let events = 0;
    const event = (type: number, date: string, elsewhere = false): { ref: string } => {
      const [year, month = 0, day = 0] = date.split('-').map(Number);
      const handle = `event${events}`;
      const place = `place${elsewhere ? 1 : 0}`;
      db.prepare('INSERT INTO event VALUES (?, ?, ?, ?)').run(
        handle, id('E', events++), place,
        JSON.stringify({ type: { value: type }, date: { dateval: [day, month, year, false] }, place }),
      );
      return { ref: handle };
    };

    for (const [i, [key, { gender, facts }]] of Object.entries(PEOPLE).entries()) {
      const [given, ...surnames] = people[key]!;
      const index = (types: number[]): number => facts.findIndex(([type]) => types.includes(type));
      db.prepare('INSERT INTO person VALUES (?, ?, ?, ?, ?, ?)').run(
        key, id('I', i), given, surnames[0]!, gender,
        JSON.stringify({
          primary_name: { first_name: given, surname_list: surnames.map((surname) => ({ surname })) },
          event_ref_list: facts.map(([type, date, elsewhere]) => event(type, date, elsewhere)),
          birth_ref_index: index([BIRTH]),
          death_ref_index: index([DEATH]),
        }),
      );
    }

    for (const [i, f] of FAMILIES.entries()) {
      db.prepare('INSERT INTO family VALUES (?, ?, ?)').run(
        `family${i}`, id('F', i),
        JSON.stringify({
          father_handle: f.father ?? null,
          mother_handle: f.mother ?? null,
          child_ref_list: f.children.map((ref) => ({ ref })),
          event_ref_list: f.married ? [event(EVENT.MARRIAGE, f.married)] : [],
        }),
      );
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}
