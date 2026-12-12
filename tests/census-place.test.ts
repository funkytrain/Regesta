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
 * 'CENSO ALICANTE 1841' put ALICANTE among them. The file names are real
 * ones from the reference archive.
 */

describe('a census names a place, not people', () => {
  test('what comes before the year is the place', () => {
    for (const [file, place] of [
      ['PADRON ALICANTE 1841.txt', 'ALICANTE'],
      ['CENSO ARANDA OBISPADO ORIHUELA 1769.pdf', 'ARANDA OBISPADO ORIHUELA'],
      ['Padrón Sosas 1693.pdf', 'Sosas'],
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
    const r = parseName('CENSO ALICANTE 1824 - CUARTEL 9º.jpg');
    assert.equal(r.place, 'ALICANTE - CUARTEL 9º');
    assert.equal(r.name, null);
    assert.equal(r.year, 1824);
  });

  test('a person after the year is still a person', () => {
    const r = parseName('CENSO LINARES 1914 ANDRES ZAMBRANA MARTOS.jpg');
    assert.equal(r.place, 'LINARES');
    assert.equal(r.name, 'ANDRES ZAMBRANA MARTOS');

    const span = parseName('CENSO LINARES 1880-81 ANDRES ZAMBRANA MOLINA .jpg');
    assert.equal(span.place, 'LINARES');
    assert.equal(span.name, 'ANDRES ZAMBRANA MOLINA');
    assert.equal(span.endYear, 1881);
  });

  test('a person alone, with no place', () => {
    const r = parseName('padron 1841 francisco portes.jpg');
    assert.equal(r.place, null);
    assert.equal(r.name, 'francisco portes');
  });

  test('a long title is neither a place nor people', () => {
    const r = parseName(
      'PADRON GENERAL DE BIENES DE ALICANTE, CON RELACIÓN DE PROPIETARIOS DE LAS FINCAS, DEL VALOR EN VENTA Y RENTA - 1806.jpg',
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
    assert.equal(parseName('CENSO Ibi 1871(1).pdf').place, 'Ibi');
    const r = parseName('CENSO callosa_sarria_1831(3).pdf');
    assert.equal(r.place, 'callosa sarria');
    assert.equal(r.year, 1831);
    assert.equal(parseName('CENSO alicante_1646.pdf').year, 1646);
  });

  test('a connector left before the year is not part of the place', () => {
    assert.equal(parseName('Padrón deSosas de Laciana de 1761.pdf').place, 'deSosas de Laciana');
  });

  test('a long place may hide a family, so it is not accepted in bulk', () => {
    const r = parseName('CENSO MARTOS PRADOS LINARES 1881 (2).jpg');
    assert.ok(r.confidence < 0.9);
    assert.ok(parseName('CENSO Ibi 1871(1).pdf').confidence >= 0.9);
  });

  test('other record types have no place', () => {
    const r = parseName('INDICE MATRIMONIO ANTON MOREL Y CATALINA SANCHEZ 1650.jpg');
    assert.equal(r.place, null);
    assert.match(r.name ?? '', /ANTON MOREL$/);
    assert.equal(r.secondName, 'CATALINA SANCHEZ');
    assert.equal(parseName('BAUTISMO VICENTA MOLL MARTINEZ 1799.jpg').place, null);
  });
});

describe('the same in English', () => {
  before(() => setProfile(loadProfileFrom(join(process.cwd(), 'profiles', 'en-parish.json'))));
  after(() => setProfile(null));

  test('a census names a place, and a person after the year', () => {
    const r = parseName('CENSUS LINARES 1881 ANDREW SMITH.jpg');
    assert.equal(r.place, 'LINARES');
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
          "INSERT INTO document (path, name, bytes, hash, present) VALUES ('a/PADRON ALICANTE 1841.txt', 'PADRON ALICANTE 1841.txt', 1, 'h', 1)",
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO suggestion (document_id, record_type, place, year, confidence, warnings) VALUES (?, 'census', 'ALICANTE', 1841, 1, '[]')",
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
    assert.equal(card.place, 'ALICANTE');
    assert.equal(card.person, null);
    const record = JSON.parse((await app.inject({ method: 'GET', url: `/api/document/${doc}` })).body);
    assert.equal(record.place, 'ALICANTE');
    assert.equal(record.person, null);
  });

  test('accepting writes the place and no people; undoing takes it back', async () => {
    await app.inject({ method: 'POST', url: '/api/review/accept', payload: { documents: [doc] } });
    assert.deepEqual({ ...row() }, { people: null, place: 'ALICANTE', date: '1841' });

    await app.inject({ method: 'POST', url: '/api/review/undo', payload: { documents: [doc] } });
    assert.deepEqual({ ...row() }, { people: null, place: null, date: null });
  });
});
