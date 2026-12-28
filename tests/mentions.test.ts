import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { NameFinder, whoIsNamed, type Context, type TreeName } from '../src/server/mentions.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';

/** Finding the people of the tree in what a document says. All invented. */

const use = (profile: string): void =>
  setProfile(loadProfileFrom(join(process.cwd(), 'profiles', `${profile}.json`)));
afterEach(() => setProfile(null));

const tree = (...names: string[]): TreeName[] => names.map((name, i) => ({ gramps_id: `I${i}`, name }));

function named(people: TreeName[], text: string, more: Partial<Context> = {}) {
  const finder = new NameFinder(people);
  return whoIsNamed(finder.find(text), {
    year: null,
    span: () => null,
    relatives: () => new Set(),
    name: (id) => id,
    rejected: new Set(),
    usual: finder.usual,
    ...more,
  });
}
const ids = (list: Array<{ gramps_id: string }>): string[] => list.map((m) => m.gramps_id).sort();

describe('names of the tree in a text', () => {
  test('they are found whatever their spelling, connectors and capitals', () => {
    use('es-parish');
    const people = tree('Isabel de la Torre Bono', 'Josefa Mora y Gil', 'Damián de la Cruz Sala');
    assert.deepEqual(ids(named(people, 'comparece Ysabel de la Torre\nBono, viuda')), ['I0']);
    assert.deepEqual(ids(named(people, 'JOSEPHA MORA GIL, SOLTERA')), ['I1']);
    assert.deepEqual(ids(named(people, 'ante mí Damian de la Cruz y Sala')), ['I2']);
  });

  test('in English too', () => {
    use('en-parish');
    const people = tree('Anne Hale', 'Peter Marlowe Ward', 'John Rook');
    assert.deepEqual(ids(named(people, 'Baptised John, son of Peter Marlowe Ward and Ann Hale.')), ['I0', 'I1']);
  });

  test('a longer name is somebody else', () => {
    use('es-parish');
    const people = tree('Juan Soler', 'Pedro Soler Vidal');
    assert.deepEqual(named(people, 'Compareció Juan Soler Ferrandis.'), []);
    assert.deepEqual(named(people, 'Compareció Pedro Juan Soler.'), []);
    assert.deepEqual(ids(named(people, 'Compareció Juan Soler, vecino.')), ['I0']);
    // Neither do words of different sentences or columns make a name.
    assert.deepEqual(named(people, 'era hijo de Juan. Soler dijo que no'), []);
  });

  test('nobody is chosen among namesakes, unless a relative is named beside', () => {
    use('es-parish');
    const people = tree('Pedro Soler Gil', 'Pedro Soler Gil', 'Ana Miró Roca');
    const relatives = (id: string) => new Set(id === 'I1' ? ['I2'] : id === 'I2' ? ['I1'] : []);
    assert.deepEqual(named(people, 'vendió Pedro Soler Gil una casa', { relatives }), []);
    const both = named(people, 'Pedro Soler Gil y su mujer Ana Miró Roca', { relatives });
    assert.deepEqual(ids(both), ['I1', 'I2']);
    assert.ok(both.every((m) => m.certainty === 'probable'));
    // Far apart, being relatives backs nothing.
    const far = named(people, `Pedro Soler Gil ${'y otras cosas '.repeat(40)} Ana Miró Roca`, { relatives });
    assert.deepEqual(ids(far), ['I2']);
  });

  test('without the second surname, only beside a relative', () => {
    use('es-parish');
    const people = [
      { gramps_id: 'I0', name: 'Pedro Soler Gil', short: 'Pedro Soler' },
      { gramps_id: 'I1', name: 'Ana Miró Roca', short: 'Ana Miró' },
    ];
    const relatives = (id: string) => new Set([id === 'I0' ? 'I1' : 'I0']);
    assert.deepEqual(named(people, 'casa de Pedro Soler', { relatives }), []);
    assert.deepEqual(ids(named(people, 'hijo de Pedro Soler y de Ana Miró', { relatives })), ['I0', 'I1']);
  });

  test('a name shorter than they usually are is nobody in particular', () => {
    use('es-parish');
    const people = tree('Juan García', 'Pedro Soler Gil', 'Ana Miró Roca');
    assert.deepEqual(named(people, 'ante Juan García, vecino'), []);
    const relatives = (id: string) => new Set(id === 'I0' ? ['I2'] : id === 'I2' ? ['I0'] : []);
    assert.deepEqual(ids(named(people, 'Juan García y su mujer Ana Miró Roca', { relatives })), ['I0', 'I2']);
  });

  test('the dates rule out whoever was not born, and make the rest likelier', () => {
    use('es-parish');
    const people = tree('Rosa Soler Gil');
    const span = () => ({ first: 1790, last: 1850 });
    const at = (year: number | null) => named(people, 'Rosa Soler Gil, viuda', { span, year })[0]?.certainty;
    assert.equal(at(1700), undefined);
    assert.equal(at(1841), 'probable');
    assert.equal(at(1990), undefined);
    assert.equal(at(null), 'uncertain');
  });

  test('whoever was ruled out is not proposed again', () => {
    use('es-parish');
    assert.deepEqual(named(tree('Rosa Soler Gil'), 'Rosa Soler Gil', { rejected: new Set(['I0']) }), []);
  });
});
