import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error - browser module in plain JavaScript, no types
import { parseDate, formatDate, isIsoDate, guessOrder } from '../src/web/dates.js';

const isos = (text: string, order?: string): string[] =>
  parseDate(text, order).candidates.map((c: { iso: string }) => c.iso);

describe('reading a typed date', () => {
  test('ISO, complete or partial, is left alone', () => {
    for (const v of ['1876', '1876-10', '1876-10-11']) {
      const r = parseDate(v);
      assert.ok(r.isIso && r.recognised && !r.ambiguous, v);
    }
    assert.ok(!isIsoDate('1876-13'));
    assert.ok(!isIsoDate('1876-02-30'));
    assert.ok(isIsoDate('1904-02-29'));
    assert.ok(!isIsoDate('1900-02-29'));
  });

  test('an ambiguous date gives both readings, the preferred order first', () => {
    const r = parseDate('11/10/1876', 'DMY');
    assert.ok(r.ambiguous);
    assert.deepEqual(isos('11/10/1876', 'DMY'), ['1876-10-11', '1876-11-10']);
    assert.deepEqual(isos('11/10/1876', 'MDY'), ['1876-11-10', '1876-10-11']);
  });

  test('when only one reading is possible, there is no ambiguity', () => {
    const r = parseDate('25/12/1876');
    assert.ok(r.recognised && !r.ambiguous);
    assert.deepEqual(isos('25/12/1876', 'MDY'), ['1876-12-25']);
    assert.deepEqual(isos('5.5.1876'), ['1876-05-05']);
  });

  test('separators and a year first are accepted', () => {
    assert.deepEqual(isos('25-12-1876'), ['1876-12-25']);
    assert.deepEqual(isos('25 12 1876'), ['1876-12-25']);
    assert.deepEqual(isos('1876/12/25'), ['1876-12-25']);
  });

  test('month names in several languages, with their fillers', () => {
    assert.deepEqual(isos('11 de octubre de 1876'), ['1876-10-11']);
    assert.deepEqual(isos('October 11, 1876'), ['1876-10-11']);
    assert.deepEqual(isos('11th Oct 1876'), ['1876-10-11']);
    assert.deepEqual(isos('3 de març de 1700'), ['1700-03-03']);
    assert.deepEqual(isos('2 setembro 1750'), ['1750-09-02']);
    assert.deepEqual(isos('octubre 1876'), ['1876-10']);
  });

  test('a year or a month and year is a partial date', () => {
    assert.deepEqual(isos('10/1876'), ['1876-10']);
    assert.deepEqual(isos('1876 octubre'), ['1876-10']);
  });

  test('what cannot be a real date is not recognised', () => {
    for (const v of ['31/02/1876', '13/13/1876', 'sometime', '11/10/76', '1876-13', '45/1876', '11 octubre']) {
      const r = parseDate(v);
      assert.ok(!r.recognised, v);
      assert.deepEqual(r.candidates, [], v);
    }
    assert.ok(parseDate('').empty);
  });
});

describe('showing a stored date', () => {
  test('follows the chosen order', () => {
    assert.equal(formatDate('1876-10-11', 'DMY'), '11/10/1876');
    assert.equal(formatDate('1876-10-11', 'MDY'), '10/11/1876');
    assert.equal(formatDate('1876-10-11', 'YMD'), '1876-10-11');
    assert.equal(formatDate('1876-10', 'DMY'), '10/1876');
    assert.equal(formatDate('1876', 'MDY'), '1876');
  });

  test('anything that is not ISO is shown as typed', () => {
    assert.equal(formatDate('c. 1876'), 'c. 1876');
    assert.equal(formatDate(null), '');
  });

  test('the system language suggests an order', () => {
    assert.equal(guessOrder('en-US'), 'MDY');
    assert.equal(guessOrder('es-ES'), 'DMY');
    assert.equal(guessOrder('sv-SE'), 'YMD');
  });
});
