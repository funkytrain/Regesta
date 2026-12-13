import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseName } from '../src/indexer/filename-parser.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';

/**
 * After the names, a comma may cite where the record is: its place, the
 * register and the folio. None of that is a person, and the years of a
 * register are the span it covers, not the date of the record.
 */

const use = (id: string) => () =>
  setProfile(loadProfileFrom(join(process.cwd(), 'profiles', `${id}.json`)));

describe('citations after the names, in Spanish', () => {
  before(use('es-parish'));
  after(() => setProfile(null));

  test('a place right after the year is the place, not a person', () => {
    const r = parseName('BAUTISMO TOMAS VIDAL ROCA 1632, VALVERDE - SAN JUAN.jpg');
    assert.equal(r.name, 'TOMAS VIDAL ROCA');
    assert.equal(r.place, 'VALVERDE - SAN JUAN');
    assert.equal(r.year, 1632);
  });

  test('the years of the register are not the date of the record', () => {
    const r = parseName('MATRIMONIO PEDRO SOLER Y ANA MIRO 1599, SAN ROQUE - VALVERDE LM 1567-1605, 158 1.png');
    assert.equal(r.name, 'PEDRO SOLER');
    assert.equal(r.secondName, 'ANA MIRO');
    assert.equal(r.place, 'SAN ROQUE - VALVERDE');
    assert.equal(r.year, 1599);
    assert.equal(r.endYear, null);
    assert.equal(r.page, 1);
  });

  test('a register and a folio alone leave neither names nor place', () => {
    const r = parseName('MATRIMONIO LUIS PUIG Y ROSA BAS 1695, LM 1684-1703, F. 86r.jpg');
    assert.equal(r.secondName, 'ROSA BAS');
    assert.equal(r.place, null);
    assert.equal(r.year, 1695);
  });

  test('a year cited on its own is the year of the record', () => {
    const r = parseName('BAUTISMO MARIA SOLER BAS, F. 216, 1644.png');
    assert.equal(r.name, 'MARIA SOLER BAS');
    assert.equal(r.year, 1644);
  });

  test('two people separated by a comma are still people', () => {
    const r = parseName('MATRIMONIO JUAN PEREZ, MARIA LOPEZ 1800.jpg');
    assert.match(r.name ?? '', /MARIA LOPEZ/);
    assert.equal(r.place, null);
  });

  test('a title of no record type keeps its commas', () => {
    assert.equal(parseName('Historia local, siglo XVIII, 1990.pdf').place, null);
  });
});

describe('citations after the names, in English', () => {
  before(use('en-parish'));
  after(() => setProfile(null));

  test('place, register and folio are read the same way', () => {
    const r = parseName('BAPTISM MARY BROWN 1802, ST ANNE - KINGSFORD, BOOK 3, F. 12.jpg');
    assert.equal(r.name, 'MARY BROWN');
    assert.equal(r.place, 'ST ANNE - KINGSFORD');
    assert.equal(r.year, 1802);
  });

  test('the years of a register are its own', () => {
    const r = parseName('MARRIAGE JOHN HILL AND ANN COLE 1751, VOL 1740-1760, F. 9v.jpg');
    assert.equal(r.secondName, 'ANN COLE');
    assert.equal(r.year, 1751);
    assert.equal(r.endYear, null);
  });
});
