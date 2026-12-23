import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseName, looksLikeCertificate } from '../src/indexer/filename-parser.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';

/**
 * The same improvements the Spanish profile has, in English: whatever the
 * name reading learns has to work in both languages.
 */
before(() => setProfile(loadProfileFrom(join(process.cwd(), 'profiles', 'en-parish.json'))));
after(() => setProfile(null));

describe('parseName with the English profile', () => {
  test('CENSUS is a census', () => {
    assert.equal(parseName('CENSUS TORREMOLAR 1881 ANDREW SMITH.jpg').recordType, 'census');
    assert.equal(parseName('CENSUS RETURN 1841.txt').recordType, 'census');
  });

  test('BIRTH is a birth and the person is only the person', () => {
    const r = parseName('BIRTH LUKE PEREZ LOPEZ 1871.jpg');
    assert.equal(r.recordType, 'birth');
    assert.equal(r.name, 'LUKE PEREZ LOPEZ');
    assert.equal(r.year, 1871);
  });

  test('a certificate, a copy or a request in front of the type is set aside', () => {
    for (const [file, type] of [
      ['DEATH CERTIFICATE GASPAR IBARRA 1900.jpg', 'burial'],
      ['CERTIFICATE OF BIRTH ELADIO CARBAJO.pdf', 'birth'],
      ['CERTIFIED COPY OF MARRIAGE JOHN SMITH AND ANN JONES 1880.jpg', 'marriage'],
      ['APPLICATION FOR CERTIFICATE OF BIRTH ANDREW SMITH.pdf', 'birth'],
      ['TRANSCRIPT OF BAPTISM MARY BROWN 1700.txt', 'baptism'],
    ] as const) {
      const r = parseName(file);
      assert.equal(r.recordType, type, file);
      assert.ok(!/CERTIFICATE|COPY|APPLICATION|TRANSCRIPT|^OF\b/.test(r.name ?? ''), `${file} -> ${r.name}`);
    }
    assert.equal(parseName('CERTIFICATE OF BIRTH ELADIO CARBAJO.pdf').name, 'ELADIO CARBAJO');
  });

  test('a prefix with no type after it leaves the name as it was', () => {
    const r = parseName('CERTIFICATE MEDICAL JOHN SMITH 1900.jpg');
    assert.equal(r.recordType, 'unknown');
    // CERTIFICATE describes the document, so it is not part of the name.
    assert.equal(r.name, 'MEDICAL JOHN SMITH');
  });

  test('a span with a two-digit end and a page with no year read the same', () => {
    const span = parseName('CENSUS TORREMOLAR 1880-81 ANDREW SMITH.jpg');
    assert.equal(span.year, 1880);
    assert.equal(span.endYear, 1881);
    const page = parseName('BIRTH FLORENCE RIESCO 1.jpg');
    assert.equal(page.name, 'FLORENCE RIESCO');
    assert.equal(page.page, 1);
  });

  test('downloads and loose notes are not records', () => {
    for (const f of ['chrome_7hW2mRQLdx.png', 'ReadMe.pdf', 'notes.txt', '20220314101523.jpg']) {
      assert.equal(looksLikeCertificate(f), false, f);
    }
    assert.equal(looksLikeCertificate('BIRTH LUKE PEREZ LOPEZ 1871.jpg'), true);
  });
});
