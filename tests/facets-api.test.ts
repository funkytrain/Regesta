import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';

/**
 * The lists of the side browser under the active filters.
 *
 * With a place chosen, the People tab must not offer people who have nothing
 * there as if clicking them gave results: it counts what each would give
 * under the filters. Each tab leaves out its own dimension, so the other
 * places, folders or types stay there to be chosen instead.
 */

let app: FastifyInstance;
let bd: DatabaseSync;
const ids: Record<string, number> = {};

const get = async (url: string) => (await app.inject({ url })).json();
const counts = (list: Array<{ name?: string; title?: string; documents: number }>) =>
  Object.fromEntries(list.map((x) => [x.name ?? x.title, x.documents]));

before(async () => {
  bd = new DatabaseSync(':memory:');
  bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db: bd, thumbnailDir: '/tmp/unused' });
  await app.ready();

  const unit = (title: string) =>
    Number(
      bd.prepare("INSERT INTO unit (level, title) VALUES ('series', ?)").run(title).lastInsertRowid,
    );
  const [north, south] = [unit('North'), unit('South')];

  const doc = (name: string, unitId: number, type: string, year: number, place: string) => {
    const id = Number(
      bd
        .prepare('INSERT INTO document (path, name, bytes, hash, present, unit_id) VALUES (?, ?, 1, ?, 1, ?)')
        .run(`c/${name}`, name, `h-${name}`, unitId).lastInsertRowid,
    );
    bd.prepare('INSERT INTO description (document_id, record_type, date, place) VALUES (?, ?, ?, ?)').run(
      id, type, String(year), place,
    );
    ids[name] = id;
    return id;
  };
  doc('a', north, 'baptism', 1700, 'Barcelona');
  doc('b', north, 'baptism', 1750, 'Girona');
  doc('c', south, 'marriage', 1800, 'Barcelona');
  doc('d', south, 'burial', 1850, 'Girona');

  const person = (name: string, docs: string[]) => {
    const pid = Number(
      bd.prepare('INSERT INTO person (name, match_key) VALUES (?, ?)').run(name, name.toUpperCase()).lastInsertRowid,
    );
    for (const d of docs) bd.prepare('INSERT INTO document_person (document_id, person_id) VALUES (?, ?)').run(ids[d], pid);
    return pid;
  };
  ids.roca = person('Roca', ['a', 'c']);
  ids.vila = person('Vila', ['b', 'd']);
  ids.solo = person('Solo', ['b']);

  const tag = (name: string, docs: string[]) => {
    const t = Number(bd.prepare('INSERT INTO tag (name) VALUES (?)').run(name).lastInsertRowid);
    for (const d of docs) bd.prepare('INSERT INTO document_tag (document_id, tag_id) VALUES (?, ?)').run(ids[d], t);
  };
  tag('family', ['a', 'c']);
  tag('request', ['b']);
});

after(async () => {
  await app.close();
  bd.close();
});

describe('lists of the browser under filters', () => {
  test('with no filters they are the whole archive', async () => {
    assert.deepEqual(counts(await get('/api/people/linked')), { Roca: 2, Vila: 2, Solo: 1 });
    assert.deepEqual(counts(await get('/api/tree/places')), { Barcelona: 2, Girona: 2 });
  });

  test('people count only what is in the chosen place, and those with none go last', async () => {
    const list = await get('/api/people/linked?place=Barcelona');
    assert.deepEqual(counts(list), { Roca: 2, Vila: 0, Solo: 0 });
    assert.equal(list[0].name, 'Roca');
    assert.deepEqual(list.slice(1).map((p: { documents: number }) => p.documents), [0, 0]);
  });

  test('a tab leaves out its own dimension: the other places stay', async () => {
    // Barcelona is chosen, and Girona still shows what it would give with the
    // rest (here nothing else), not 0 for being "another place".
    assert.deepEqual(counts(await get('/api/tree/places?place=Barcelona')), { Barcelona: 2, Girona: 2 });
    // Under a record type, places count that type's documents.
    assert.deepEqual(counts(await get('/api/tree/places?type=baptism')), { Barcelona: 1, Girona: 1 });
    assert.deepEqual(counts(await get('/api/tree/places?type=marriage')), { Barcelona: 1, Girona: 0 });
  });

  test('tags count what carries them under the filters', async () => {
    assert.deepEqual(counts(await get('/api/tags?place=Girona')), { family: 0, request: 1 });
    // Ticked tags narrow one another, so they count under each other.
    assert.deepEqual(counts(await get(`/api/tags?tag=1`)), { family: 2, request: 0 });
  });

  test('folders are counted under the filters, and a folder left with nothing shows 0', async () => {
    const nodes = await get('/api/tree/folders?type=marriage');
    assert.deepEqual(counts(nodes), { North: 0, South: 1 });
  });

  test('record types keep every type and century, with what is left of each', async () => {
    const types = await get('/api/tree/record-types?place=Barcelona');
    const byType = Object.fromEntries(types.map((t: { type: string; total: number }) => [t.type, t.total]));
    assert.deepEqual(byType, { baptism: 1, marriage: 1, burial: 0 });
    // Its own dimension is left out: choosing baptisms does not hide marriages.
    const own = await get('/api/tree/record-types?type=baptism');
    assert.equal(own.find((t: { type: string }) => t.type === 'marriage').total, 1);
  });

  test('filters combine, and a text search narrows the lists too', async () => {
    assert.deepEqual(counts(await get('/api/people/linked?place=Girona&type=baptism')), {
      Vila: 1, Solo: 1, Roca: 0,
    });
    const found = await get('/api/people/linked?q=zzzzzz');
    assert.ok(found.every((p: { documents: number }) => p.documents === 0));
  });

  test('searching is unchanged: it still applies every filter', async () => {
    const r = await get('/api/search?place=Barcelona&type=marriage');
    assert.equal(r.total, 1);
  });
});
