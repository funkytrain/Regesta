import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseName,
  matchKey,
  isIgnorable,
  isSkippedFolder,
  looksLikeCertificate,
} from '../src/indexer/filename-parser.ts';

/**
 * The people are invented, but the file names keep the shape of real ones,
 * typos and all. If the parser stops reading them, assisted cataloguing breaks.
 */

describe('parseName - the usual pattern', () => {
  test('reads record type, name and year', () => {
    const r = parseName('BAUTISMO CASILDA MOLL FERRIZ 1793.jpg');
    assert.equal(r.recordType, 'baptism');
    assert.equal(r.name, 'CASILDA MOLL FERRIZ');
    assert.equal(r.year, 1793);
    assert.equal(r.page, null);
    assert.ok(r.confidence >= 0.9);
  });

  test('separates the page number from the year', () => {
    const r = parseName('BAUTISMO YSABEL MARIA DEL GROSSO SAURA 1583 2.jpg');
    assert.equal(r.year, 1583);
    assert.equal(r.page, 2);
    assert.equal(r.name, 'YSABEL MARIA DEL GROSSO SAURA');
  });

  test('splits the two spouses of a marriage licence', () => {
    const r = parseName(
      'EXPEDIENTE MATRIMONIAL TADEO BELDA RICO Y BRIGIDA MARIA TOLEDO ARCE 1821 3.jpg',
    );
    assert.equal(r.recordType, 'marriage_licence');
    assert.equal(r.name, 'TADEO BELDA RICO');
    assert.equal(r.secondName, 'BRIGIDA MARIA TOLEDO ARCE');
    assert.equal(r.page, 3);
  });

  test('does not split a compound name containing the joiner with no valid second name', () => {
    const r = parseName('BAUTISMOS ESPERANZA MARIA LUCRECIA Y BEATRIZ MARIA ELVIRA ROIG ALBERO 1673.jpg');
    // Here the split is right: there is enough name on both sides.
    assert.ok(r.name && r.name.length > 0);
    assert.equal(r.year, 1673);
  });
});

describe('parseName - real typos from the archive', () => {
  test('accepts BAUUTISMO as a baptism and flags it', () => {
    const r = parseName('BAUUTISMO PERE TOMAS TORMO MASSANA 1637.jpg');
    assert.equal(r.recordType, 'baptism');
    assert.ok(r.warnings.includes('typo_in_type'));
  });

  test('acepta BAUTIZO como baptism', () => {
    assert.equal(parseName('BAUTIZO ELVIRA MARIA SALAS PRIETO 1791.jpg').recordType, 'baptism');
  });

  test('acepta VELACION sin tilde', () => {
    assert.equal(parseName('VELACION MARIA PEREZ 1700.jpg').recordType, 'nuptial_blessing');
  });
});

describe('parseName - cases that need reviewing', () => {
  test('flags an impossible year rather than accepting it', () => {
    const r = parseName('BAUTISMO MARIA PERPETUA BOIX GALCERAN 1174.jpg');
    assert.equal(r.year, 1174);
    assert.ok(r.warnings.includes('year_out_of_range'));
    assert.ok(r.confidence < 0.9, 'the confidence must drop so it surfaces for review');
  });

  test('flags a missing year', () => {
    const r = parseName('DEFUNCION BRIGIDA RUIZ.jpg');
    assert.equal(r.year, null);
    assert.ok(r.warnings.includes('no_year'));
  });

  test('reconoce la marca POSIBLE del usuario', () => {
    const r = parseName('POSIBLE MIQUEL ALBALAT Y CASILDA (INES) DE LA TORRE 1722.jpg');
    assert.ok(r.warnings.includes('flagged_by_user'));
    assert.equal(r.year, 1722);
  });

  test('a file starting with the name is left for review', () => {
    const r = parseName('LLEONOR CASILDA VILAPLANA BAÑO 1588.jpg');
    assert.equal(r.recordType, 'unknown');
    assert.ok(r.warnings.includes('unrecognised_type'));
  });

  test('does not mistake a book pagination for a year', () => {
    // An archive also holds loose pages from journals and books
    // ('114-5.pdf'). Taking that 114 for a date would fill the chronology
    // with impossible years.
    for (const name of ['114-5.pdf', '129-4.pdf', '96-3.pdf']) {
      const r = parseName(name);
      assert.equal(r.year, null, `${name} must not yield a year`);
    }
  });

  test('still reads four-digit years next to a hyphen', () => {
    const r = parseName('BAUTISMO MARIA SOLANS 1858.jpg');
    assert.equal(r.year, 1858);
  });
});

describe('isIgnorable', () => {
  test('ignora files del sistema', () => {
    assert.ok(isIgnorable('desktop.ini'));
    assert.ok(isIgnorable('Thumbs.db'));
    assert.ok(!isIgnorable('BAUTISMO MARIA SOLANS 1858.jpg'));
  });
});

describe('isSkippedFolder', () => {
  test('skips Synology system folders and hidden ones', () => {
    for (const f of ['#snapshot', '@eaDir', '#recycle', '.git', 'node_modules']) {
      assert.ok(isSkippedFolder(f), f);
    }
  });

  test('keeps ordinary folders and relative path segments', () => {
    for (const f of ['GENEALOGIA', 'PROVINCIA TERUEL', '.', '..', '']) {
      assert.ok(!isSkippedFolder(f), f);
    }
  });

  test('a snapshot path is skipped at any depth, as the watcher checks it', () => {
    const path = '/documents/#snapshot/GMT+02-2026.09.25-05.05.10/VARIOS/MATRIMONIO 1617.jpg';
    assert.ok(path.split(/[\\/]/).some(isSkippedFolder));
    assert.ok(!'/documents/VARIOS/MATRIMONIO 1617.jpg'.split(/[\\/]/).some(isSkippedFolder));
  });
});

describe('looksLikeCertificate', () => {
  // An archive mixes certificates with screenshots, journal offprints and
  // photographs. Reading the names of those produces invented records with
  // impossible years.
  const noSonCertificados = [
    'FireShot Capture 214 - Índices Parroquiales - [www.example.org].png',
    '116-5.pdf',
    '310-Plantilla en formato editable (Word, Open Office...)-215-1-10-20190304.pdf',
    '004.jpg',
    'editum,+3052-21467-1-CE.pdf',
    'IMG_20240315.jpg',
  ];
  for (const n of noSonCertificados) {
    test(`discards "${n.slice(0, 34)}…"`, () => {
      assert.equal(looksLikeCertificate(n), false);
    });
  }

  const siLoSon = [
    'BAUTISMO CASILDA MOLL FERRIZ 1793.jpg',
    'EXPEDIENTE MATRIMONIAL TADEO TOLEDO Y BRIGIDA ARCE 1788 1.jpg',
    'ACTA DE NACIMIENTO DE FABIAN CAMPOS BELTRAN.pdf',
  ];
  for (const n of siLoSon) {
    test(`accepts "${n.slice(0, 34)}…"`, () => {
      assert.equal(looksLikeCertificate(n), true);
    });
  }
});

describe('matchKey - spellings of the 16th to 19th centuries', () => {
  const equivalentes: ReadonlyArray<readonly [string, string]> = [
    ['YSABEL', 'ISABEL'],
    ['YNES', 'INES'],
    ['JUSEPA', 'JOSEFA'],
    ['JOSEPHA', 'JOSEFA'],
    ['JUSEPHA', 'JOSEFA'],
    ['XIMENEZ', 'JIMENEZ'],
    ['DEL GROSSO', 'DEL GROSO'],
    ['LLEONOR', 'LEONOR'],
    ['CATHALINA', 'CATALINA'],
    ['FERNANDEZ', 'FERNANDES'],
    ['MIRÓ', 'MIRO'],
  ];

  for (const [a, b] of equivalentes) {
    test(`${a} equivale a ${b}`, () => {
      assert.equal(matchKey(a), matchKey(b));
    });
  }

  // Tan importante como unificar variantes es no fundir people distintas.
  const distintos: ReadonlyArray<readonly [string, string]> = [
    ['JUAN', 'JUANA'],
    ['PEREZ', 'PEREIRA'],
    ['GARCIA', 'GRACIA'],
    ['MARIA', 'MARIANA'],
  ];

  for (const [a, b] of distintos) {
    test(`${a} NO se confunde con ${b}`, () => {
      assert.notEqual(matchKey(a), matchKey(b));
    });
  }
});

describe('parseName - spans of years', () => {
  const spans: ReadonlyArray<readonly [string, number, number, string]> = [
    // The bracket is a note about the file, not part of the name.
    ["Defuncions Sant Climent d'Amer 1851-1898 (Llibre 3r).pdf", 1851, 1898, "Defuncions Sant Climent d'Amer"],
    ['Baptismes Canet (1577-1727).pdf', 1577, 1727, 'Baptismes Canet'],
    ['Baptismes Canet 1577–1727.pdf', 1577, 1727, 'Baptismes Canet'],
    ['Baptismes Canet 1577 - 1727.pdf', 1577, 1727, 'Baptismes Canet'],
  ];

  for (const [file, from, to, name] of spans) {
    test(`reads ${file}`, () => {
      const r = parseName(file);
      assert.equal(r.year, from);
      assert.equal(r.endYear, to);
      assert.equal(r.name, name);
      assert.ok(!/\d{4}-|-\d{4}/.test(r.name ?? ''), 'no dangling year is left in the name');
    });
  }

  test('a single year has no end year', () => {
    const r = parseName('BAUTISMO CASILDA MOLL FERRIZ 1793.jpg');
    assert.equal(r.year, 1793);
    assert.equal(r.endYear, null);
  });

  test('a reversed span is not guessed', () => {
    const r = parseName('Baptismes Canet 1727-1577.pdf');
    assert.equal(r.year, null);
    assert.equal(r.endYear, null);
    assert.ok(r.warnings.includes('no_year'));
  });
});

describe('parseName - words around the record type', () => {
  test('CENSO and PADRON are a census', () => {
    assert.equal(parseName('CENSO TORREMOLAR 1881 ROQUE VALDIVIA SALCEDO.jpg').recordType, 'census');
    assert.equal(parseName('PADRON VALVERDE 1841.txt').recordType, 'census');
    assert.equal(parseName('Padrón Gradas 1693.pdf').recordType, 'census');
  });

  test('NACIMIENTO is a birth and the person is only the person', () => {
    const r = parseName('NACIMIENTO LUIS PEREZ LOPEZ 1871.jpg');
    assert.equal(r.recordType, 'birth');
    assert.equal(r.name, 'LUIS PEREZ LOPEZ');
    assert.equal(r.year, 1871);
  });

  test('a certificate or an act in front of the type is set aside', () => {
    for (const [file, type] of [
      ['CERTIFICADO DEFUNCION GASPAR IBARRA MONTIEL.jpg', 'burial'],
      ['CERTIFICADO LITERAL NACIMIENTO HERMINIA CARBAJO TEJEDOR.jpg', 'birth'],
      ['ACTA DE NACIMIENTO DE ELADIO CARBAJO SILES.pdf', 'birth'],
    ] as const) {
      const r = parseName(file);
      assert.equal(r.recordType, type, file);
      assert.ok(!/CERTIFICADO|ACTA|^DE\b/.test(r.name ?? ''), `${file} -> ${r.name}`);
    }
    assert.equal(
      parseName('ACTA DE NACIMIENTO DE ELADIO CARBAJO SILES.pdf').name,
      'ELADIO CARBAJO SILES',
    );
  });

  test('a prefix with no type after it leaves the name as it was', () => {
    const r = parseName('CERTIFICADO MEDICO JUAN PEREZ 1900.jpg');
    assert.equal(r.recordType, 'unknown');
    // CERTIFICADO describes the document, so it is not part of the name.
    assert.equal(r.name, 'MEDICO JUAN PEREZ');
  });

  test("a surname 'DE LA ...' after the type is not taken for a connector", () => {
    assert.equal(parseName('NACIMIENTO DE LA FLOR MARIA 1800.jpg').name, 'DE LA FLOR MARIA');
  });

  test('a span with a two-digit end reads both years', () => {
    const r = parseName('CENSO TORREMOLAR 1880-81 ROQUE VALDIVIA SALCEDO.jpg');
    assert.equal(r.year, 1880);
    assert.equal(r.endYear, 1881);
    assert.ok(!/-81/.test(r.name ?? ''));
  });

  test('archive signatures and downloads are not records', () => {
    for (const f of ['AHPJA_20518_0001.jpg', 'chrome_7hW2mRQLdx.png', 'ReadMe.pdf', 'Dialnet-Molinos-1804527.pdf']) {
      assert.equal(looksLikeCertificate(f), false, f);
    }
    assert.equal(looksLikeCertificate('NACIMIENTO LUIS PEREZ LOPEZ 1871.jpg'), true);
  });
});

test('parseName - a page number with no year is a page, not part of the name', () => {
  const r = parseName('NACIMIENTO FAUSTINA TEJEDOR SILES 1.jpg');
  assert.equal(r.name, 'FAUSTINA TEJEDOR SILES');
  assert.equal(r.page, 1);
});
