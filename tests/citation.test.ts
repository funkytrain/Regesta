import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error - browser module in plain JavaScript, no types
import { buildCitation, citationDate, readableName } from '../src/web/citation.js';

/**
 * The citation of a document. Invented archive, invented people: it is the
 * shape of the text that is under test, not any real record.
 */

const TODAY = new Date('2026-12-19T10:00:00Z');

const complete = {
  name: 'BAUTISMO TOMAS VIDAL ROCA 1632.jpg',
  record_type: 'baptism',
  person: 'TOMAS VIDAL DE LA ROCA',
  person_2: null,
  year: 1632,
  path_to_root: [
    { title: 'Parish of San Juan' },
    { title: 'Baptisms' },
  ],
  description: {
    title: null,
    date: '1632-05-14',
    end_date: null,
    folio: '12v',
    place: 'Valverde',
    reference_code: 'L-3',
    provenance_archive: 'Diocesan Archive',
    provenance_reference: null,
    provenance_consulted_on: null,
    provenance_url: null,
    provenance_name: 'Diocesan Archive, visit 2024',
  },
};

describe('the citation of a document', () => {
  test('in Spanish, as free text', () => {
    const c = buildCitation(complete, 'es', TODAY);
    assert.equal(
      c.text,
      'Diocesan Archive, Parish of San Juan, Baptisms, sig. L-3, f. 12v: ' +
        '«Bautismo de Tomas Vidal de la Roca», 14 de mayo de 1632, Valverde. ' +
        'Consultado el 19 de diciembre de 2026.',
    );
    assert.deepEqual(c.missing, []);
  });

  test('in English, as free text', () => {
    const c = buildCitation(complete, 'en', TODAY);
    assert.equal(
      c.text,
      'Diocesan Archive, Parish of San Juan, Baptisms, ref. L-3, fol. 12v: ' +
        '«Baptism of Tomas Vidal de la Roca», 14 May 1632, Valverde. ' +
        'Accessed 19 December 2026.',
    );
  });

  test('for Gramps, the source and the page apart', () => {
    const c = buildCitation(complete, 'es', TODAY);
    assert.equal(c.source, 'Diocesan Archive, Parish of San Juan, Baptisms');
    assert.equal(c.page, 'sig. L-3, f. 12v');
    assert.equal(c.date, '1632-05-14');
    assert.equal(
      c.gramps,
      [
        'Fuente: Diocesan Archive, Parish of San Juan, Baptisms',
        'Volumen/Página: sig. L-3, f. 12v',
        'Fecha: 1632-05-14',
        'Bautismo de Tomas Vidal de la Roca. Consultado el 19 de diciembre de 2026.',
      ].join('\n'),
    );
  });

  test('what the record does not have is left out and reported', () => {
    const c = buildCitation(
      { name: 'x.jpg', record_type: 'baptism', person: 'ANA MIRO', path_to_root: [], description: null },
      'en',
      TODAY,
    );
    assert.equal(c.text, '«Baptism of Ana Miro». Accessed 19 December 2026.');
    assert.deepEqual(c.missing, ['archive', 'reference', 'folio', 'date']);
    assert.equal(c.source, '');
    assert.equal(c.page, '');
    assert.ok(!c.gramps.includes('Volume/Page'));
  });

  test('the day it was consulted at the archive wins over today', () => {
    const d = { ...complete, description: { ...complete.description, provenance_consulted_on: '2024-07' } };
    assert.match(buildCitation(d, 'es', TODAY).text, /Consultado el julio de 2024\.$/);
    assert.match(buildCitation(d, 'en', TODAY).text, /Accessed July 2024\.$/);
  });

  test('a title written by hand is used as it is', () => {
    const d = { ...complete, description: { ...complete.description, title: 'Baptisms, book 3' } };
    assert.match(buildCitation(d, 'en', TODAY).text, /«Baptisms, book 3»/);
  });

  test('a span of years is not given to Gramps as a date', () => {
    const d = {
      ...complete,
      description: { ...complete.description, date: '1632', end_date: '1640', folio: null },
    };
    const c = buildCitation(d, 'en', TODAY);
    assert.equal(c.date, '');
    assert.ok(!c.gramps.includes('Date:'));
    assert.match(c.text, /1632–1640/);
  });

  test('the address of the source goes in, before the consultation', () => {
    const d = {
      ...complete,
      description: { ...complete.description, provenance_url: 'https://archive.example/doc/1' },
    };
    assert.match(
      buildCitation(d, 'en', TODAY).text,
      /Valverde\. https:\/\/archive\.example\/doc\/1\. Accessed 19 December 2026\.$/,
    );
  });

  test('a folio that already says what it is is not given another abbreviation', () => {
    for (const folio of ['f. 12v', 'fol. 12v', 'folio 3', 'p. 4']) {
      const d = { ...complete, description: { ...complete.description, folio } };
      const c = buildCitation(d, 'es', TODAY);
      assert.ok(c.page.endsWith(folio), c.page);
    }
  });

  test('two people', () => {
    const d = { ...complete, record_type: 'marriage', person: 'PEDRO SOLER', person_2: 'ANA MIRO' };
    d.description = { ...complete.description };
    assert.match(buildCitation(d, 'es', TODAY).text, /«Matrimonio de Pedro Soler y Ana Miro»/);
    assert.match(buildCitation(d, 'en', TODAY).text, /«Marriage of Pedro Soler and Ana Miro»/);
  });
});

describe('the date of consultation', () => {
  test('is today when that is the rule, even if the provenance has a date', () => {
    const withDate = { ...complete, description: { ...complete.description, provenance_consulted_on: '2020-01-02' } };
    assert.match(buildCitation(withDate, 'en', TODAY).text, /2020/);
    const c = buildCitation(withDate, 'en', TODAY, { consulted: 'today' });
    assert.doesNotMatch(c.text, /2020/);
    assert.match(c.text, /2026/);
  });
});

describe('the parts of a citation', () => {
  test('dates, complete or partial, in both languages', () => {
    assert.equal(citationDate('1802-05-14', 'es'), '14 de mayo de 1802');
    assert.equal(citationDate('1802-05', 'es'), 'mayo de 1802');
    assert.equal(citationDate('1802', 'es'), '1802');
    assert.equal(citationDate('1802-05-14', 'en'), '14 May 1802');
    assert.equal(citationDate('1802-05', 'en'), 'May 1802');
    assert.equal(citationDate('circa 1802', 'en'), 'circa 1802');
  });

  test('names in capitals are made readable, names written by hand are not touched', () => {
    assert.equal(readableName('MARIA DEL CARMEN D\'ORS'), "Maria del Carmen D'Ors");
    assert.equal(readableName('Josep de la Torre'), 'Josep de la Torre');
    assert.equal(readableName('JEAN-PIERRE LOPEZ'), 'Jean-Pierre Lopez');
    assert.equal(readableName(''), '');
  });
});
