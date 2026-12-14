import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';

/** Browsing by place and by linked person, and the title of a record. */

let app: FastifyInstance;
let bd: DatabaseSync;
let first: number;
let second: number;

const get = async (url: string) => JSON.parse((await app.inject({ method: 'GET', url })).body);
const found = async (url: string) => (await get(url)).results.map((d: any) => d.id).sort();

function document(name: string): number {
  return Number(
    bd
      .prepare('INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, 100, ?, 1)')
      .run(`folder/${name}`, name, `h-${name}`).lastInsertRowid,
  );
}

const describeAs = (id: number, payload: Record<string, string>) =>
  app.inject({ method: 'PUT', url: `/api/description/${id}`, payload });

before(async () => {
  bd = new DatabaseSync(':memory:');
  bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db: bd, thumbnailDir: '/tmp/no-usado', gramps: null });
  await app.ready();

  first = document('book.pdf');
  second = document('roll.pdf');
  await describeAs(first, { title: 'Baptisms, book 3', place: 'Alcoy', date: '1802', end_date: '1840' });
  await describeAs(second, { place: ' ALCOY ' });
});

after(async () => {
  await app.close();
  bd.close();
});

describe('places', () => {
  test('differences of case and spacing are one place', async () => {
    assert.deepEqual(await get('/api/tree/places'), [{ name: 'Alcoy', documents: 2 }]);
    assert.deepEqual(await found('/api/search?place=alcoy'), [first, second]);
    assert.deepEqual(await found('/api/search?place=Elche'), []);
  });

  test('typing offers the places already used, once each', async () => {
    assert.deepEqual(await get('/api/places/suggest?q=alc'), [{ name: 'Alcoy', documents: 2 }]);
    assert.deepEqual(await get('/api/places/suggest?q=%20ALCOY'), [{ name: 'Alcoy', documents: 2 }]);
    assert.deepEqual(await get('/api/places/suggest?q=Elche'), []);
    assert.deepEqual(await get('/api/places/suggest'), []);
  });
});

describe('title and end date', () => {
  test('come with the search results, and the title is searchable', async () => {
    const r = await get('/api/search?q=Baptisms');
    assert.equal(r.results[0].title, 'Baptisms, book 3');
    assert.equal(r.results[0].end_date, '1840');
  });
});

describe('linked people', () => {
  test('are listed once, whichever way the document was linked', async () => {
    const person = Number(
      bd.prepare("INSERT INTO person (gramps_id, name) VALUES ('I0001', 'Ana Gil')").run()
        .lastInsertRowid,
    );
    // From the record of one document, and from an entry of both.
    bd.prepare('INSERT INTO document_person (document_id, person_id) VALUES (?, ?)').run(
      first,
      person,
    );
    for (const id of [first, second]) {
      const entry = bd.prepare('INSERT INTO entry (document_id) VALUES (?)').run(id).lastInsertRowid;
      bd.prepare("INSERT INTO link (person_id, entry_id, role) VALUES (?, ?, 'witness')").run(
        person,
        entry,
      );
    }

    assert.deepEqual(await get('/api/people/linked'), [
      { id: person, name: 'Ana Gil', gramps_id: 'I0001', documents: 2 },
    ]);
    assert.deepEqual(await found(`/api/search?person=${person}`), [first, second]);
    assert.equal((await get(`/api/document/${second}`)).recorded[0].role, 'witness');
  });
});

describe('several tags', () => {
  test('list only the documents carrying all of them', async () => {
    const tag = bd.prepare('INSERT INTO tag (name) VALUES (?)');
    const maternal = Number(tag.run('maternal line').lastInsertRowid);
    const reviewed = Number(tag.run('reviewed').lastInsertRowid);
    const mark = bd.prepare('INSERT INTO document_tag (document_id, tag_id) VALUES (?, ?)');
    mark.run(first, maternal);
    mark.run(second, maternal);
    mark.run(second, reviewed);

    assert.deepEqual(await found(`/api/search?tag=${maternal}`), [first, second]);
    assert.deepEqual(await found(`/api/search?tag=${maternal},${reviewed}`), [second]);
  });
});

describe('folder counts', () => {
  test('count the documents of each folder, and of those below it', async () => {
    const unit = bd.prepare("INSERT INTO unit (parent_id, level, title) VALUES (?, 'series', ?)");
    const top = Number(unit.run(null, 'top').lastInsertRowid);
    const below = Number(unit.run(top, 'below').lastInsertRowid);
    bd.prepare('UPDATE document SET unit_id = ? WHERE id = ?').run(top, first);
    bd.prepare('UPDATE document SET unit_id = ? WHERE id = ?').run(below, second);

    const tree = await get('/api/tree/folders');
    assert.deepEqual(tree.map((n: any) => [n.title, n.documents]), [['below', 1], ['top', 2]]);
    const scheme = await get('/api/classification');
    assert.deepEqual(scheme.map((n: any) => [n.title, n.documents]), [['top', 1], ['below', 1]]);
  });
});
