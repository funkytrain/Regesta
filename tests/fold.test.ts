import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold } from '../src/web/common.js';

/** The filter boxes must ignore accents, as the main search does. */
test('fold ignores case and diacritics', () => {
  assert.equal(fold('María'), fold('maria'));
  assert.equal(fold('Fares i Juïnyà'), 'fares i juinya');
  assert.ok(fold('Fares i Juïnyà').includes(fold('Juinya')));
  assert.equal(fold(null), '');
});
