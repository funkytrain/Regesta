import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parseName } from '../src/indexer/filename-parser.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';

const CATALAN = fileURLToPath(new URL('../profiles/ca-parish.json', import.meta.url));

before(() => setProfile(loadProfileFrom(CATALAN)));
after(() => setProfile(null));

describe('parseName - spellings ending in an accented letter', () => {
  for (const [word, type] of [
    ['DEFUNCIÓ', 'burial'],
    ['CONFIRMACIÓ', 'confirmation'],
  ] as const) {
    test(`reads ${word}`, () => {
      const r = parseName(`${word} ANNA ROCA 1850.jpg`);
      assert.equal(r.recordType, type);
      assert.equal(r.name, 'ANNA ROCA');
    });
  }

  test('reads PADRÓ, and what follows it is the town', () => {
    const r = parseName('PADRÓ GIRONA 1850 ANNA ROCA.jpg');
    assert.equal(r.recordType, 'census');
    assert.equal(r.place, 'GIRONA');
    assert.equal(r.name, 'ANNA ROCA');
  });

  test('reads a file name stored with decomposed accents', () => {
    const r = parseName('DEFUNCIÓ ANNA ROCA 1850.jpg'.normalize('NFD'));
    assert.equal(r.recordType, 'burial');
    assert.equal(r.name, 'ANNA ROCA');
  });

  test('does not match a spelling inside a longer word', () => {
    assert.equal(parseName('ACTAÚ ANNA ROCA 1850.jpg').recordType, 'unknown');
    assert.equal(parseName('CENSAL ANNA ROCA 1850.jpg').recordType, 'unknown');
  });
});

describe('parseName - ISO dates', () => {
  test('takes the year and leaves no month or day in the name', () => {
    const r = parseName('1907-07-07 ANNA ROCA.jpg');
    assert.equal(r.year, 1907);
    assert.equal(r.name, 'ANNA ROCA');
  });

  test('finds the record type after a leading date', () => {
    const r = parseName('1907-07-07 BAPTISME ANNA ROCA.jpg');
    assert.equal(r.recordType, 'baptism');
    assert.equal(r.name, 'ANNA ROCA');
  });

  test('reads a trailing date and the page after it', () => {
    const r = parseName('BAPTISME ANNA ROCA 1907-07-07 2.jpg');
    assert.equal(r.year, 1907);
    assert.equal(r.page, 2);
    assert.equal(r.name, 'ANNA ROCA');
  });

  test('copes with underscores around the date', () => {
    const r = parseName('1907-07-07_ANNA_ROCA.jpg');
    assert.equal(r.year, 1907);
    assert.equal(r.name, 'ANNA ROCA');
  });

  test('flags a date outside the profile range', () => {
    assert.ok(parseName('1165-07-07 carta.jpg').warnings.includes('year_out_of_range'));
  });
});
