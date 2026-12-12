import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseName, looksLikeCertificate, readsAnything } from '../src/indexer/filename-parser.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';
import { openDb, type DB } from '../src/server/db.ts';
import { index, refreshPendingReadings } from '../src/indexer/indexer.ts';

/**
 * Words in a file name that are not a person: notes in brackets, forms of
 * address, words describing the document, page numbers, street addresses.
 * Read as people, they put 'SOBRESEIMIENTO EXPEDIENTE' or 'Mi pueblo' among
 * them. The file names are real ones from the reference archive.
 */

const read = (file: string) => {
  const r = parseName(file);
  return { type: r.recordType, name: r.name, second: r.secondName, place: r.place, year: r.year, page: r.page };
};

describe('what is not a name, in Spanish', () => {
  test('a note in brackets is not part of the name', () => {
    assert.deepEqual(read('SOLICITUD CERTIFICADO NACIMIENTO ANDRES ZAMBRANA MARTOS (ANTIGUA).pdf'), {
      type: 'birth', name: 'ANDRES ZAMBRANA MARTOS', second: null, place: null, year: null, page: null,
    });
  });

  test('a note in brackets may give the record type', () => {
    assert.deepEqual(read('JOSE RAMON FERNANDEZ CUESTA (NUEVA ANOTACION BAUTISMO) 1957.jpg'), {
      type: 'baptism', name: 'JOSE RAMON FERNANDEZ CUESTA', second: null, place: null, year: 1957, page: null,
    });
  });

  test('a connector after the prefix, and a form of address, are not the name', () => {
    assert.deepEqual(read('CERTIFICADO LITERAL DE DEFUNCIÓN DE D. FRANCISCO MIRALLES CANDELA.pdf'), {
      type: 'burial', name: 'FRANCISCO MIRALLES CANDELA', second: null, place: null, year: null, page: null,
    });
    assert.equal(parseName('SOLICITUD CERTIFICADO LITERAL NACIMIENTO EZEQUIEL (JUSTIFICANTE).pdf').name, 'EZEQUIEL');
    assert.equal(parseName('CERTIFICADO FALLECIMIENTO MARIA RAMOS ALFOSEA.jpg').recordType, 'burial');
  });

  test('words describing the document are taken off the name', () => {
    assert.deepEqual(read('ANDRES ZAMBRANA MARTOS CITA MOZO 1923 PAG 6.pdf'), {
      type: 'unknown', name: 'ANDRES ZAMBRANA MARTOS', second: null, place: null, year: 1923, page: 6,
    });
    assert.equal(parseName('SOBRESEIMIENTO EXPEDIENTE ANDRES ZAMBRANA MARTOS 1945.pdf').name, 'ANDRES ZAMBRANA MARTOS');
    assert.equal(parseName('FIRMA MANUEL RIESCO.jpg').name, 'MANUEL RIESCO');
  });

  test('with no record type, a single word is nobody', () => {
    for (const file of ['Mi pueblo.jpg', 'concepcionosoriochichon.png', '33S7-9Y2W-146.jpg']) {
      assert.equal(parseName(file).name, null, file);
    }
    // With a record type, one name is still a name.
    assert.equal(parseName('BAUTISMO JUAN 1700.jpg').name, 'JUAN');
  });

  test('a title downloaded from the web is not a record', () => {
    assert.equal(
      looksLikeCertificate(
        'el-marqus-de-rafal-y-el-levantamiento-de-orihuela-en-la-guerra-de-sucesin-1706-ensayo-histrico-por-alfonso-pardo-y-manuel-de-villena-marqus-de-rafal-madrid-1910-0.pdf',
      ),
      false,
    );
    assert.equal(looksLikeCertificate('Imagen de WhatsApp 2025-01-13 a las 21.31.12_20b5a852.jpg'), false);
    assert.equal(looksLikeCertificate('CENSO LINARES 1881 ANDRES ZAMBRANA MOLINA.jpg'), true);
  });

  test('E joins two people, as Y does', () => {
    const r = parseName('CENSO LINARES 1896 ANDRES ZAMBRANA MOLINA E ISABEL MARTOS.jpg');
    assert.equal(r.name, 'ANDRES ZAMBRANA MOLINA');
    assert.equal(r.secondName, 'ISABEL MARTOS');
    assert.equal(parseName('MATRIMONIO MANUEL BURLO ARQUES E ISABEL PORTES DIEZ 1880.JPG').secondName, 'ISABEL PORTES DIEZ');
  });

  test('in a census, a street and its number belong to the place', () => {
    assert.deepEqual(read('PADRON LINARES 1841 MIGUEL MARTOS ARMIJO Y ANA SOTES VIUDA CALLE ERAS BAJAS 25.jpg'), {
      type: 'census', name: 'MIGUEL MARTOS ARMIJO', second: 'ANA SOTES VIUDA',
      place: 'LINARES - CALLE ERAS BAJAS 25', year: 1841, page: null,
    });
  });

  test('a reference code after a census year is no district', () => {
    assert.equal(parseName('Padron-Beniajan-Leg.-1060-n.-2.12-9.pdf').place, 'Beniajan-Leg');
  });

  test('a record or an index naming a type: the type is not part of the name', () => {
    assert.deepEqual(read('PARTIDA BAUTISMO MANUEL BURLÓ PORTES 1896.JPG'), {
      type: 'baptism', name: 'MANUEL BURLÓ PORTES', second: null, place: null, year: 1896, page: null,
    });
    assert.equal(parseName('PARTIDA DE NACIMIENTO DE JUAN ANTONIO ARBOLEDAS LOZANO.pdf').recordType, 'birth');
    assert.deepEqual(read('INDICE MATRIMONIO ANTON MOREL Y CATALINA SANCHEZ 1650.jpg'), {
      type: 'index', name: 'ANTON MOREL', second: 'CATALINA SANCHEZ', place: null, year: 1650, page: null,
    });
    // A record naming nobody's type stays a record.
    assert.equal(parseName('PARTIDA JUAN PEREZ 1700.jpg').recordType, 'record');
  });
});

describe('titles, notes and families, in Spanish', () => {
  test('document words come off one after another, with the DE between them', () => {
    assert.equal(parseName('CARTA MANUSCRITA ANDRES ZAMBRANA MARTOS.jpg').name, 'ANDRES ZAMBRANA MARTOS');
    assert.equal(parseName('EXPEDIENTE DE ENCAUSADO ANDRES ZAMBRANA MARTOS.pdf').name, 'ANDRES ZAMBRANA MARTOS');
    assert.equal(parseName('LITERAL JUAN PEREZ.jpg').name, 'JUAN PEREZ');
    // Someone's letter is still theirs.
    assert.equal(parseName('CARTA DE JUAN PEREZ GARCIA.jpg').name, 'JUAN PEREZ GARCIA');
  });

  test('after a document word, the number at the end is a page', () => {
    assert.deepEqual(read('TESTAMENTO MARIA MOREL SANCHEZ 3.jpg'), {
      type: 'unknown', name: 'MARIA MOREL SANCHEZ', second: null, place: null, year: null, page: 3,
    });
  });

  test('a title is nobody', () => {
    assert.equal(parseName('Libro de honor de los navarros (Lerin en pag 382).pdf').name, null);
    assert.equal(parseName('Catálogo del Archivo Histórico Diocesano de León.pdf').name, null);
    // Names written with capitals, or all in small letters, are still names.
    assert.equal(parseName('María Remedios Burló Miralles.jpg').name, 'María Remedios Burló Miralles');
    assert.equal(parseName('remedios martinez bernabe (ultima).png').name, 'remedios martinez bernabe');
  });

  test('a note of the user names nobody', () => {
    for (const file of [
      'CONTACTO PÁRROCOS CALIZZANO Y OSIGLIA.txt',
      'CONVERSACION CON MAURO RISANI.txt',
      'LÍNEAS DE INVESTIGACIÓN.txt',
    ]) {
      const r = parseName(file);
      assert.equal(r.name, null, file);
      assert.equal(r.secondName, null, file);
    }
    // With a record type, a text file is a transcription and keeps its people.
    assert.equal(parseName('TRANSCRIPCIÓN ACTA DE BAUTISMO JOAQUIN ARSENIO CUESTA RODRIGUEZ.txt').name, 'JOAQUIN ARSENIO CUESTA RODRIGUEZ');
  });

  test('a name a program made up is not a record', () => {
    assert.equal(looksLikeCertificate('c2afedef-6e5b-4518-b0e0-3a96893b22b9.JPG'), false);
    assert.equal(looksLikeCertificate('4301ca27-45c3-454b-b664-9ac7d5a4a02f.JPG'), false);
  });

  test('in a census, a family before its town is told apart, and checked by hand', () => {
    const r = parseName('CENSO MARIA PRADAS ALCAIDE LINARES 1893-94.jpg');
    assert.equal(r.place, 'LINARES');
    assert.equal(r.name, 'MARIA PRADAS ALCAIDE');
    assert.ok(r.confidence < 0.9);
    assert.equal(parseName('CENSO MARTOS PRADOS LINARES 1881.jpg').name, 'MARTOS PRADOS');
  });

  test('but a place with particles or place words stays whole', () => {
    assert.equal(parseName('PADRON SAN VICENTE DEL RASPEIG 1850.jpg').place, 'SAN VICENTE DEL RASPEIG');
    assert.equal(parseName('CENSO ARANDA OBISPADO ORIHUELA 1769.pdf').place, 'ARANDA OBISPADO ORIHUELA');
    assert.equal(parseName('CENSO ARANDA OBISPADO ORIHUELA 1769.pdf').name, null);
  });

  test('a publication or a note is about no one', () => {
    assert.equal(parseName('GUIA ARCHIVO HISTORICO MUNICIPAL JIJONA.pdf').name, null);
    assert.equal(parseName('CATALOGO MINERO DISTRITO LINARES - LA CAROLINA.pdf').name, null);
  });

  test('a year alone is not worth a card', () => {
    assert.equal(readsAnything(parseName('ORIHUELA JUNIO 2025 HECHO.docx')), false);
    assert.equal(readsAnything(parseName('FIRMA MANUEL RIESCO.jpg')), true);
  });

  test('the type may come last, after a comma', () => {
    assert.deepEqual(read('ANTONIA ARBOLEDAS GALINDO, TRANSCRIPCIÓN ACTA DE NACIMIENTO.txt'), {
      type: 'birth', name: 'ANTONIA ARBOLEDAS GALINDO', second: null, place: null, year: null, page: null,
    });
  });

  test('a translation and an article in front of the type are set aside', () => {
    assert.deepEqual(read('TRADUCCIÓN MATRIMONIO FRANCESCO RAMETTA.txt'), {
      type: 'marriage', name: 'FRANCESCO RAMETTA', second: null, place: null, year: null, page: null,
    });
    assert.deepEqual(read('EL PADRON DE LACIANA DE 1761.pdf'), {
      type: 'census', name: null, second: null, place: 'LACIANA', year: 1761, page: null,
    });
  });

  test('a municipal census with no year names its person', () => {
    const r = parseName('CENSO MUNICIPAL JOSE GALINDO NAJERA.txt');
    assert.equal(r.recordType, 'census');
    assert.equal(r.name, 'JOSE GALINDO NAJERA');
    assert.equal(r.place, null);
  });
});

describe('what is not a name, in English', () => {
  before(() => setProfile(loadProfileFrom(join(process.cwd(), 'profiles', 'en-parish.json'))));
  after(() => setProfile(null));

  test('notes, forms of address and document words are not the name', () => {
    assert.equal(parseName('BIRTH CERTIFICATE JOHN SMITH (OLD COPY) 1890.pdf').name, 'JOHN SMITH');
    assert.equal(parseName('ANN BROWN (NEW ENTRY OF BAPTISM) 1957.jpg').recordType, 'baptism');
    assert.equal(parseName('DEATH OF MR. JOHN SMITH 1900.pdf').name, 'JOHN SMITH');
    assert.deepEqual(read('SIGNATURE JOHN SMITH 1923 PAGE 6.pdf'), {
      type: 'unknown', name: 'JOHN SMITH', second: null, place: null, year: 1923, page: 6,
    });
    assert.equal(parseName('My village.jpg').name, null);
  });

  test('in a census, a street belongs to the place', () => {
    const r = parseName('CENSUS BRISTOL 1841 JOHN SMITH AND ANN JONES 25 HIGH STREET.jpg');
    assert.equal(r.place, 'BRISTOL - 25 HIGH STREET');
    assert.equal(r.name, 'JOHN SMITH');
    assert.equal(r.secondName, 'ANN JONES');
    assert.equal(r.page, null);
  });

  test('titles, notes, pages after document words and families', () => {
    assert.equal(parseName('HANDWRITTEN LETTER JOHN SMITH.jpg').name, 'JOHN SMITH');
    assert.equal(parseName('Book of honour of the parish (page 382).pdf').name, null);
    assert.equal(parseName('CATALOGUE OF THE ARCHIVE OF LEON.pdf').name, null);
    assert.equal(parseName('CONVERSATION WITH MARY BROWN.txt').name, null);
    assert.equal(parseName('LETTER MARY BROWN 3.jpg').page, 3);
    const r = parseName('CENSUS MARY ANNE BROWN LEEDS 1881.jpg');
    assert.equal(r.place, 'LEEDS');
    assert.equal(r.name, 'MARY ANNE BROWN');
    assert.equal(parseName('CENSUS WOODHOUSE PARISH LEEDS 1881.jpg').place, 'WOODHOUSE PARISH LEEDS');
    assert.equal(parseName('GUIDE TO THE ARCHIVES OF LEEDS.pdf').name, null);
    assert.equal(parseName('MARY BROWN, TRANSCRIPT OF BAPTISM.txt').recordType, 'baptism');
    assert.equal(parseName('MARY BROWN, TRANSCRIPT OF BAPTISM.txt').name, 'MARY BROWN');
    assert.equal(parseName('TRANSLATION OF MARRIAGE JOHN SMITH 1700.txt').name, 'JOHN SMITH');
    assert.equal(parseName('THE CENSUS OF LEEDS 1841.pdf').place, 'LEEDS');
  });

  test('a record or an index naming a type', () => {
    assert.equal(parseName('ENTRY BAPTISM MARY BROWN 1700.jpg').recordType, 'baptism');
    assert.equal(parseName('INDEX MARRIAGE JOHN SMITH AND ANN JONES 1700.jpg').name, 'JOHN SMITH');
  });
});

describe('a file of which nothing can be read', () => {
  let dir: string;
  let root: string;
  let db: DB;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'regesta-noise-'));
    root = join(dir, 'archive');
    mkdirSync(root);
    db = openDb(join(dir, 'regesta.db'));
  });
  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('never enters the review queue, and leaves it if it was there', async () => {
    writeFileSync(join(root, 'Mi pueblo.jpg'), 'x');
    writeFileSync(join(root, 'FIRMA MANUEL RIESCO.jpg'), 'y');
    await index(db, { root, thumbnailDir: join(dir, 't'), thumbnails: false });
    const names = () =>
      (db.prepare('SELECT s.name FROM suggestion s ORDER BY s.name').all() as Array<{ name: string }>).map((r) => r.name);
    assert.deepEqual(names(), ['MANUEL RIESCO']);

    // An old reading, from before the rule, is taken out of the queue.
    const doc = db.prepare("SELECT id FROM document WHERE name = 'Mi pueblo.jpg'").get() as { id: number };
    db.prepare(
      "INSERT INTO suggestion (document_id, record_type, name, confidence, warnings) VALUES (?, 'unknown', 'Mi pueblo', 0.35, '[]')",
    ).run(doc.id);
    refreshPendingReadings(db);
    assert.deepEqual(names(), ['MANUEL RIESCO']);
  });
});
