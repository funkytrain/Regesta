import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { parseName } from '../src/indexer/filename-parser.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';

/**
 * A census names the town it covers, not a person. Read as people,
 * 'CENSO VALVERDE 1841' put VALVERDE among them. The file names are
 * invented, built on the patterns seen in real archives.
 */

describe('a census names a place, not people', () => {
  test('what comes before the year is the place', () => {
    for (const [file, place] of [
      ['PADRON VALVERDE 1841.txt', 'VALVERDE'],
      ['CENSO BELMONTE OBISPADO CASTROVIEJO 1769.pdf', 'BELMONTE OBISPADO CASTROVIEJO'],
      ['Padrón Gradas 1693.pdf', 'Gradas'],
    ] as const) {
      const r = parseName(file);
      assert.equal(r.recordType, 'census', file);
      assert.equal(r.place, place, file);
      assert.equal(r.name, null, file);
      assert.equal(r.secondName, null, file);
      assert.ok(!r.warnings.includes('no_name'), file);
    }
  });

  test('a district after a dash belongs to the place', () => {
    const r = parseName('CENSO VALVERDE 1824 - CUARTEL 9º.jpg');
    assert.equal(r.place, 'VALVERDE - CUARTEL 9º');
    assert.equal(r.name, null);
    assert.equal(r.year, 1824);
  });

  test('a person after the year is still a person', () => {
    const r = parseName('CENSO TORREMOLAR 1914 ROQUE VALDIVIA OTERO.jpg');
    assert.equal(r.place, 'TORREMOLAR');
    assert.equal(r.name, 'ROQUE VALDIVIA OTERO');

    const span = parseName('CENSO TORREMOLAR 1880-81 ROQUE VALDIVIA SALCEDO .jpg');
    assert.equal(span.place, 'TORREMOLAR');
    assert.equal(span.name, 'ROQUE VALDIVIA SALCEDO');
    assert.equal(span.endYear, 1881);
  });

  test('a person alone, with no place', () => {
    const r = parseName('padron 1841 ramiro cuellar.jpg');
    assert.equal(r.place, null);
    assert.equal(r.name, 'ramiro cuellar');
  });

  test('a long title is neither a place nor people', () => {
    const r = parseName(
      'PADRON DE RIQUEZA DE VALVERDE, CON NOTA DE VECINOS, CASAS, HEREDADES Y LO QUE RINDEN - 1806.jpg',
    );
    assert.equal(r.recordType, 'census');
    assert.equal(r.place, null);
    assert.equal(r.name, null);
    assert.equal(r.secondName, null);
    assert.equal(r.year, 1806);
    // Something to look at, so it stays out of the bulk accept.
    assert.ok(r.confidence < 0.9);
  });

  test('a copy marker and underscores do not get into the place', () => {
    assert.equal(parseName('CENSO Ues 1871(1).pdf').place, 'Ues');
    const r = parseName('CENSO torre_alba_1831(3).pdf');
    assert.equal(r.place, 'torre alba');
    assert.equal(r.year, 1831);
    assert.equal(parseName('CENSO valverde_1646.pdf').year, 1646);
  });

  test('a connector left before the year is not part of the place', () => {
    assert.equal(parseName('Padrón deGradas de Valdesil de 1761.pdf').place, 'deGradas de Valdesil');
  });

  test('a long place may hide a family, so it is not accepted in bulk', () => {
    const r = parseName('CENSO OTERO QUEVEDO TORREMOLAR 1881 (2).jpg');
    assert.ok(r.confidence < 0.9);
    assert.ok(parseName('CENSO Ues 1871(1).pdf').confidence >= 0.9);
  });

  test('other record types have no place', () => {
    const r = parseName('INDICE MATRIMONIO BRUNO ESPINO Y LEONOR CABAÑAS 1650.jpg');
    assert.equal(r.place, null);
    assert.match(r.name ?? '', /BRUNO ESPINO$/);
    assert.equal(r.secondName, 'LEONOR CABAÑAS');
    assert.equal(parseName('BAUTISMO VICENTA MOLL MARTINEZ 1799.jpg').place, null);
  });
});

describe('the same in English', () => {
  before(() => setProfile(loadProfileFrom(join(process.cwd(), 'profiles', 'en-parish.json'))));
  after(() => setProfile(null));

  test('a census names a place, and a person after the year', () => {
    const r = parseName('CENSUS TORREMOLAR 1881 ANDREW SMITH.jpg');
    assert.equal(r.place, 'TORREMOLAR');
    assert.equal(r.name, 'ANDREW SMITH');
    const town = parseName('CENSUS BRISTOL 1841 - WARD 9.jpg');
    assert.equal(town.place, 'BRISTOL - WARD 9');
    assert.equal(town.name, null);
  });
});

describe('the place read from a census reaches the record', () => {
  let app: FastifyInstance;
  let db: DatabaseSync;
  let doc: number;

  before(async () => {
    db = new DatabaseSync(':memory:');
    db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
    app = Fastify({ logger: false });
    registerApi(app, { db, thumbnailDir: '/tmp/unused', gramps: null });
    await app.ready();
    doc = Number(
      db
        .prepare(
          "INSERT INTO document (path, name, bytes, hash, present) VALUES ('a/PADRON VALVERDE 1841.txt', 'PADRON VALVERDE 1841.txt', 1, 'h', 1)",
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO suggestion (document_id, record_type, place, year, confidence, warnings) VALUES (?, 'census', 'VALVERDE', 1841, 1, '[]')",
    ).run(doc);
  });

  after(async () => {
    await app.close();
    db.close();
  });

  const row = () =>
    db.prepare('SELECT people, place, date FROM description WHERE document_id = ?').get(doc) as
      | { people: string | null; place: string | null; date: string | null }
      | undefined;

  test('the review card and the document record show it as the place', async () => {
    const queue = JSON.parse((await app.inject({ method: 'GET', url: '/api/review/queue' })).body);
    const card = queue.results.find((r: any) => r.id === doc);
    assert.equal(card.place, 'VALVERDE');
    assert.equal(card.person, null);
    const record = JSON.parse((await app.inject({ method: 'GET', url: `/api/document/${doc}` })).body);
    assert.equal(record.place, 'VALVERDE');
    assert.equal(record.person, null);
  });

  test('accepting writes the place and no people; undoing takes it back', async () => {
    await app.inject({ method: 'POST', url: '/api/review/accept', payload: { documents: [doc] } });
    assert.deepEqual({ ...row() }, { people: null, place: 'VALVERDE', date: '1841' });

    await app.inject({ method: 'POST', url: '/api/review/undo', payload: { documents: [doc] } });
    assert.deepEqual({ ...row() }, { people: null, place: null, date: null });
  });
});
