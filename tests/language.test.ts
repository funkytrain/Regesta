import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { saidByTheCode, saidByThePage, saidByTheServer, everyString } from './texts.ts';
// @ts-ignore -- plain JavaScript, it has no types
import es from '../src/web/lang/es.js';

/**
 * Whatever is added to the interface in English has to be said in Spanish
 * too, and what is no longer said must not be left behind.
 */

/** Said the same in both. */
const SAME = new Set(['Regesta', 'DOC']);

describe('the interface in Spanish', () => {
  const said = [...saidByTheCode(), ...saidByThePage(), ...saidByTheServer()];

  test('nothing is left in English', () => {
    const missing = said.filter((text) => !(text in es) && !SAME.has(text));
    assert.deepEqual(missing, [], 'add them to src/web/lang/es.js');
  });

  test('there is nothing that nobody says', () => {
    const known = new Set([...said, ...everyString()]);
    assert.deepEqual(Object.keys(es).filter((text) => !known.has(text)), []);
  });

  test('the gaps and the tags are the same', () => {
    const inside = (text: string) =>
      (text.match(/\{\d\}|<[^>]+>|&\w+;/g) ?? []).filter((x) => x !== '&quot;').sort();
    for (const [english, spanish] of Object.entries(es as Record<string, string>)) {
      assert.deepEqual(inside(spanish), inside(english), english);
    }
  });
});
