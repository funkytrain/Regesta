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
 * them. The file names are invented.
 */

const read = (file: string) => {
  const r = parseName(file);
  return { type: r.recordType, name: r.name, second: r.secondName, place: r.place, year: r.year, page: r.page };
};

describe('what is not a name, in Spanish', () => {
  test('a note in brackets is not part of the name', () => {
    assert.deepEqual(read('SOLICITUD CERTIFICADO NACIMIENTO ROQUE VALDIVIA OTERO (ANTIGUA).pdf'), {
      type: 'birth', name: 'ROQUE VALDIVIA OTERO', second: null, place: null, year: null, page: null,
    });
  });

  test('a note in brackets may give the record type', () => {
    assert.deepEqual(read('MARCOS FABIAN CARBAJO SILES (NUEVA ANOTACION BAUTISMO) 1953.jpg'), {
      type: 'baptism', name: 'MARCOS FABIAN CARBAJO SILES', second: null, place: null, year: 1953, page: null,
    });
  });

  test('a connector after the prefix, and a form of address, are not the name', () => {
    assert.deepEqual(read('CERTIFICADO LITERAL DE DEFUNCIÓN DE D. DAMIAN FUSTER ALDANA.pdf'), {
      type: 'burial', name: 'DAMIAN FUSTER ALDANA', second: null, place: null, year: null, page: null,
    });
    assert.equal(parseName('SOLICITUD CERTIFICADO LITERAL NACIMIENTO ANSELMO (JUSTIFICANTE).pdf').name, 'ANSELMO');
    assert.equal(parseName('CERTIFICADO FALLECIMIENTO OLVIDO IBARRA PINEDA.jpg').recordType, 'burial');
  });

  test('words describing the document are taken off the name', () => {
    assert.deepEqual(read('ROQUE VALDIVIA OTERO CITA MOZO 1926 PAG 4.pdf'), {
      type: 'unknown', name: 'ROQUE VALDIVIA OTERO', second: null, place: null, year: 1926, page: 4,
    });
    assert.equal(parseName('SOBRESEIMIENTO EXPEDIENTE ROQUE VALDIVIA OTERO 1948.pdf').name, 'ROQUE VALDIVIA OTERO');
    assert.equal(parseName('FIRMA TOMAS BALAGUER.jpg').name, 'TOMAS BALAGUER');
  });

  test('with no record type, a single word is nobody', () => {
    for (const file of ['Mi pueblo.jpg', 'amparoruanoorduna.png', '44XQ-7ZK1-25L.jpg']) {
      assert.equal(parseName(file).name, null, file);
    }
    // With a record type, one name is still a name.
    assert.equal(parseName('BAUTISMO JUAN 1700.jpg').name, 'JUAN');
  });

  test('a title downloaded from the web is not a record', () => {
    assert.equal(
      looksLikeCertificate(
        'la-villa-de-valverde-y-sus-senorios-en-la-edad-moderna-1706-ensayo-historico-de-un-cronista-local-madrid-1910-0.pdf',
      ),
      false,
    );
    assert.equal(looksLikeCertificate('Imagen de WhatsApp 2024-03-02 a las 10.15.40_1a2b3c4d.jpg'), false);
    assert.equal(looksLikeCertificate('CENSO TORREMOLAR 1881 ROQUE VALDIVIA SALCEDO.jpg'), true);
  });

  test('E joins two people, as Y does', () => {
    const r = parseName('CENSO TORREMOLAR 1896 ROQUE VALDIVIA SALCEDO E ELENA OTERO.jpg');
    assert.equal(r.name, 'ROQUE VALDIVIA SALCEDO');
    assert.equal(r.secondName, 'ELENA OTERO');
    assert.equal(parseName('MATRIMONIO AURELIO MENDIZABAL SOLA E INES TORRALBA HUETE 1880.JPG').secondName, 'INES TORRALBA HUETE');
  });

  test('in a census, a street and its number belong to the place', () => {
    assert.deepEqual(read('PADRON TORREMOLAR 1846 BENITO URRUTIA PALOMO Y ROSA LEDESMA VIUDA CALLE DEL HORNO 17.jpg'), {
      type: 'census', name: 'BENITO URRUTIA PALOMO', second: 'ROSA LEDESMA VIUDA',
      place: 'TORREMOLAR - CALLE DEL HORNO 17', year: 1846, page: null,
    });
  });

  test('a reference code after a census year is no district', () => {
    assert.equal(parseName('Padron-Benimar-Leg.-2075-n.-4.15-3.pdf').place, 'Benimar-Leg');
  });

  test('a record or an index naming a type: the type is not part of the name', () => {
    assert.deepEqual(read('PARTIDA BAUTISMO AURELIO MENDIZABAL SOLA 1896.JPG'), {
      type: 'baptism', name: 'AURELIO MENDIZABAL SOLA', second: null, place: null, year: 1896, page: null,
    });
    assert.equal(parseName('PARTIDA DE NACIMIENTO DE JUAN ANTONIO MOYANO CORBERA.pdf').recordType, 'birth');
    assert.deepEqual(read('INDICE MATRIMONIO BRUNO ESPINO Y LEONOR CABAÑAS 1650.jpg'), {
      type: 'index', name: 'BRUNO ESPINO', second: 'LEONOR CABAÑAS', place: null, year: 1650, page: null,
    });
    // A record naming nobody's type stays a record.
    assert.equal(parseName('PARTIDA JUAN PEREZ 1700.jpg').recordType, 'record');
  });
});

describe('titles, notes and families, in Spanish', () => {
  test('document words come off one after another, with the DE between them', () => {
    assert.equal(parseName('CARTA MANUSCRITA ROQUE VALDIVIA OTERO.jpg').name, 'ROQUE VALDIVIA OTERO');
    assert.equal(parseName('EXPEDIENTE DE ENCAUSADO ROQUE VALDIVIA OTERO.pdf').name, 'ROQUE VALDIVIA OTERO');
    assert.equal(parseName('LITERAL JUAN PEREZ.jpg').name, 'JUAN PEREZ');
    // Someone's letter is still theirs.
    assert.equal(parseName('CARTA DE JUAN PEREZ GARCIA.jpg').name, 'JUAN PEREZ GARCIA');
  });

  test('after a document word, the number at the end is a page', () => {
    assert.deepEqual(read('TESTAMENTO CLARA ESPINO VILAR 3.jpg'), {
      type: 'unknown', name: 'CLARA ESPINO VILAR', second: null, place: null, year: null, page: 3,
    });
  });

  test('a title is nobody', () => {
    assert.equal(parseName('Memorias de una cofradía de pescadores (Peñalba en pag 214).pdf').name, null);
    assert.equal(parseName('Catálogo de la Biblioteca Capitular de Castroviejo.pdf').name, null);
    // Names written with capitals, or all in small letters, are still names.
    assert.equal(parseName('Amparo Celestina Ruano Orduña.jpg').name, 'Amparo Celestina Ruano Orduña');
    assert.equal(parseName('amparo ruano orduña (ultima).png').name, 'amparo ruano orduña');
  });

  test('a note of the user names nobody', () => {
    for (const file of [
      'CONTACTO PÁRROCOS VALLEROSA Y PIANELLO.txt',
      'CONVERSACION CON PIERO LANZONI.txt',
      'LÍNEAS DE INVESTIGACIÓN.txt',
    ]) {
      const r = parseName(file);
      assert.equal(r.name, null, file);
      assert.equal(r.secondName, null, file);
    }
    // With a record type, a text file is a transcription and keeps its people.
    assert.equal(parseName('TRANSCRIPCIÓN ACTA DE BAUTISMO BERNABE ELADIO CARBAJO SILES.txt').name, 'BERNABE ELADIO CARBAJO SILES');
  });

  test('a name a program made up is not a record', () => {
    assert.equal(looksLikeCertificate('9f3a1c2e-7b4d-4521-a0e9-5c6d7e8f9a0b.JPG'), false);
    assert.equal(looksLikeCertificate('0b7e5c2a-1d3f-4a6b-9c8d-2e4f6a8b0c1d.JPG'), false);
  });

  test('in a census, a family before its town is told apart, and checked by hand', () => {
    const r = parseName('CENSO ROSALIA QUEVEDO LUNA TORREMOLAR 1893-94.jpg');
    assert.equal(r.place, 'TORREMOLAR');
    assert.equal(r.name, 'ROSALIA QUEVEDO LUNA');
    assert.ok(r.confidence < 0.9);
    assert.equal(parseName('CENSO OTERO QUEVEDO TORREMOLAR 1881.jpg').name, 'OTERO QUEVEDO');
  });

  test('but a place with particles or place words stays whole', () => {
    assert.equal(parseName('PADRON SAN PEDRO DEL ROMERAL 1850.jpg').place, 'SAN PEDRO DEL ROMERAL');
    assert.equal(parseName('CENSO BELMONTE OBISPADO CASTROVIEJO 1769.pdf').place, 'BELMONTE OBISPADO CASTROVIEJO');
    assert.equal(parseName('CENSO BELMONTE OBISPADO CASTROVIEJO 1769.pdf').name, null);
  });

  test('a publication or a note is about no one', () => {
    assert.equal(parseName('GUIA ARCHIVO HISTORICO MUNICIPAL PEÑALBA.pdf').name, null);
    assert.equal(parseName('CATALOGO MINERO DISTRITO TORREMOLAR - LA SOLANA.pdf').name, null);
  });

  test('a year alone is not worth a card', () => {
    assert.equal(readsAnything(parseName('CASTROVIEJO MARZO 2019 HECHO.docx')), false);
    assert.equal(readsAnything(parseName('FIRMA TOMAS BALAGUER.jpg')), true);
  });

  test('the type may come last, after a comma', () => {
    assert.deepEqual(read('ADELA MOYANO CORBERA, TRANSCRIPCIÓN ACTA DE NACIMIENTO.txt'), {
      type: 'birth', name: 'ADELA MOYANO CORBERA', second: null, place: null, year: null, page: null,
    });
  });

  test('a translation and an article in front of the type are set aside', () => {
    assert.deepEqual(read('TRADUCCIÓN MATRIMONIO ANGELO PISTONE.txt'), {
      type: 'marriage', name: 'ANGELO PISTONE', second: null, place: null, year: null, page: null,
    });
    assert.deepEqual(read('EL PADRON DE VALDESIL DE 1761.pdf'), {
      type: 'census', name: null, second: null, place: 'VALDESIL', year: 1761, page: null,
    });
  });

  test('a municipal census with no year names its person', () => {
    const r = parseName('CENSO MUNICIPAL JULIAN ROBLEDO ESCOBAR.txt');
    assert.equal(r.recordType, 'census');
    assert.equal(r.name, 'JULIAN ROBLEDO ESCOBAR');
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
    assert.equal(parseName('Book of honour of the parish (page 214).pdf').name, null);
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
    writeFileSync(join(root, 'FIRMA TOMAS BALAGUER.jpg'), 'y');
    await index(db, { root, thumbnailDir: join(dir, 't'), thumbnails: false });
    const names = () =>
      (db.prepare('SELECT s.name FROM suggestion s ORDER BY s.name').all() as Array<{ name: string }>).map((r) => r.name);
    assert.deepEqual(names(), ['TOMAS BALAGUER']);

    // An old reading, from before the rule, is taken out of the queue.
    const doc = db.prepare("SELECT id FROM document WHERE name = 'Mi pueblo.jpg'").get() as { id: number };
    db.prepare(
      "INSERT INTO suggestion (document_id, record_type, name, confidence, warnings) VALUES (?, 'unknown', 'Mi pueblo', 0.35, '[]')",
    ).run(doc.id);
    refreshPendingReadings(db);
    assert.deepEqual(names(), ['TOMAS BALAGUER']);
  });
});
