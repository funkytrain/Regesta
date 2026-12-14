import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { insideOf } from '../src/server/paths.ts';

/**
 * The application serves files from the user's folder and is exposed on the
 * local network. Without this check, a crafted request could read any file
 * on the machine.
 */

const BASE = resolve('regesta/data/miniaturas');

describe('control de rutas', () => {
  test('acepta una path normal dentro de la folder', () => {
    assert.notEqual(insideOf(BASE, '39/39aa9df3.webp'), null);
  });

  test('rechaza salir con ..', () => {
    assert.equal(insideOf(BASE, '../../../windows/win.ini'), null);
    assert.equal(insideOf(BASE, '..'), null);
  });

  test('rechaza una path absoluta', () => {
    assert.equal(insideOf(BASE, resolve('/windows/win.ini')), null);
  });

  test('rechaza los .. intercalados', () => {
    assert.equal(insideOf(BASE, 'ab/../../../etc/passwd'), null);
  });

  test('a sibling folder with a similar prefix does not get through', () => {
    // 'thumbnails-other' starts the same as 'thumbnails': without comparing
    // against the separator, the prefix alone would pass it.
    assert.equal(insideOf(BASE, '../miniaturas-otras/x.webp'), null);
  });
});
