/**
 * A small archive made up for trying Regesta out, in Spanish or in English.
 *
 * Everything in it is invented: the people, the place, the archive and the
 * dates. The families are chained together (a marriage, the baptisms of the
 * children, a burial) so that people, places, duplicates, the review queue
 * and the citations all have something to show.
 *
 * The images are not photographs of anything. A handwritten page is drawn as
 * lines of ink, seeded by the file name so that each is different and the
 * same name always gives the same page; no fonts are needed to draw them, so
 * it looks the same on any machine. What the documents say is in their
 * descriptions, and in the text and PDF files, which hold real text.
 */

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { DB } from '../server/db.js';
import { inTransaction } from '../server/db.js';

export type DemoLanguage = 'es' | 'en';

/** The profile that reads the file names of each demo. */
export const DEMO_PROFILE: Record<DemoLanguage, string> = { es: 'es-parish', en: 'en-parish' };

interface Item {
  /** Folder and file name, inside the archive. */
  path: string;
  kind: 'image' | 'pdf' | 'text';
  /** What the page says, for a text or a PDF. */
  text?: string;
  /** A second copy of another file, byte for byte: a duplicate. */
  copyOf?: string;
  /** What to write in its description, if it is to be described. */
  describe?: {
    type: string;
    date: string;
    folio: string;
    people: string;
    reference: string;
    abstract: string;
    transcription: string;
  };
}

interface Content {
  parish: string;
  place: string;
  archive: string;
  fonds: { title: string; reference: string; scope: string };
  items: Item[];
}

const ES: Content = {
  parish: 'Parroquia de San Roque (Valverde)',
  place: 'Valverde',
  archive: 'Archivo Diocesano de Valverde',
  fonds: {
    title: 'Parroquia de San Roque (Valverde)',
    reference: 'ADV-SR',
    scope: 'Libros sacramentales de la parroquia de San Roque, de Valverde: bautismos, matrimonios y entierros.',
  },
  items: [
    {
      path: 'Parroquia de San Roque (Valverde)/Matrimonios/MATRIMONIO PEDRO SOLER Y ANA MIRO 1599.jpg',
      kind: 'image',
      describe: {
        type: 'marriage', date: '1599-11-14', folio: '3r', reference: 'ADV-SR/M-1',
        people: 'Pedro Soler y Ana Miró',
        abstract: 'Matrimonio de Pedro Soler, labrador, y Ana Miró, hija de Joan Miró y de Isabel Roca.',
        transcription: 'En catorce de noviembre de mil quinientos noventa y nueve casé a Pedro Soler con Ana Miró, hija de Joan Miró y de Isabel Roca. Fueron testigos Gaspar Vidal y Bernat Roca.',
      },
    },
    {
      path: 'Parroquia de San Roque (Valverde)/Bautismos/BAUTISMO JUAN SOLER 1601.jpg',
      kind: 'image',
      describe: {
        type: 'baptism', date: '1601-03-02', folio: '41v', reference: 'ADV-SR/B-1',
        people: 'Juan Soler',
        abstract: 'Bautismo de Juan, hijo de Pedro Soler y de Ana Miró. Padrino: Gaspar Vidal.',
        transcription: 'En dos de marzo de mil seiscientos uno bauticé a Juan, hijo de Pedro Soler y de Ana Miró. Fue padrino Gaspar Vidal.',
      },
    },
    { path: 'Parroquia de San Roque (Valverde)/Bautismos/BAUUTISMO MARIA SOLER 1603.jpg', kind: 'image' },
    {
      path: 'Parroquia de San Roque (Valverde)/Matrimonios/MATRIMONIO JUAN SOLER Y ISABEL VIDAL 1625.jpg',
      kind: 'image',
      describe: {
        type: 'marriage', date: '1625-06-20', folio: '17v', reference: 'ADV-SR/M-2',
        people: 'Juan Soler e Isabel Vidal',
        abstract: 'Matrimonio de Juan Soler, hijo de Pedro Soler y de Ana Miró, con Isabel Vidal, hija de Gaspar Vidal.',
        transcription: 'En veinte de junio de mil seiscientos veinticinco casé a Juan Soler, hijo de Pedro Soler y de Ana Miró, con Isabel Vidal, hija de Gaspar Vidal.',
      },
    },
    { path: 'Parroquia de San Roque (Valverde)/Bautismos/BAUTISMO PEDRO SOLER VIDAL 1627.jpg', kind: 'image' },
    { path: 'Parroquia de San Roque (Valverde)/Bautismos/BAUTISMO ANA SOLER VIDAL 1630.jpg', kind: 'image' },
    { path: 'Parroquia de San Roque (Valverde)/Bautismos/BAUTISMO TOMAS VIDAL ROCA 1632.jpg', kind: 'image' },
    {
      path: 'Parroquia de San Roque (Valverde)/Defunciones/ENTIERRO PEDRO SOLER 1640.jpg',
      kind: 'image',
      describe: {
        type: 'burial', date: '1640-01-09', folio: '88r', reference: 'ADV-SR/D-1',
        people: 'Pedro Soler',
        abstract: 'Entierro de Pedro Soler, viudo de Ana Miró. Sin testamento.',
        transcription: 'En nueve de enero de mil seiscientos cuarenta enterré a Pedro Soler, viudo de Ana Miró. No hizo testamento.',
      },
    },
    { path: 'Parroquia de San Roque (Valverde)/Defunciones/ENTIERRO ANA MIRO 1652.jpg', kind: 'image' },
    // The same file, kept twice.
    {
      path: 'Copias de trabajo/MATRIMONIO PEDRO SOLER Y ANA MIRO 1599.jpg',
      kind: 'image',
      copyOf: 'Parroquia de San Roque (Valverde)/Matrimonios/MATRIMONIO PEDRO SOLER Y ANA MIRO 1599.jpg',
    },
    {
      path: 'Padrones/PADRON VALVERDE 1841.pdf',
      kind: 'pdf',
      text: 'Padrón de vecinos de Valverde, año 1841. Casa 1: Roque Vidal, labrador, y su familia. Casa 2: Rosa Soler, viuda.',
    },
    {
      path: 'Papeles de familia/Carta de Rosa Soler sobre la casa.txt',
      kind: 'text',
      text: 'Valverde, 3 de abril de 1862. Querido primo: te escribo para decirte que la casa de los Soler sigue en pie, y que he guardado los libros de la parroquia que me pediste.',
    },
    { path: 'Papeles de familia/Casa de los Soler.jpg', kind: 'image' },
    // Scans nobody has sorted yet: they wait in the review queue.
    { path: 'Papeles de familia/ENTIERRO ISABEL VIDAL.jpg', kind: 'image' },
    { path: 'Papeles de familia/JUAN SOLER 1650.jpg', kind: 'image' },
    { path: 'Papeles de familia/IMG_4032.jpg', kind: 'image' },
  ],
};

const EN: Content = {
  parish: 'St Roch Parish (Marlow Green)',
  place: 'Marlow Green',
  archive: 'Diocesan Archive of Marlow Green',
  fonds: {
    title: 'St Roch Parish (Marlow Green)',
    reference: 'DAM-SR',
    scope: 'Registers of the parish of St Roch, Marlow Green: baptisms, marriages and burials.',
  },
  items: [
    {
      path: 'St Roch Parish (Marlow Green)/Marriages/MARRIAGE PETER MARLOWE AND ANNE HALE 1599.jpg',
      kind: 'image',
      describe: {
        type: 'marriage', date: '1599-11-14', folio: '3r', reference: 'DAM-SR/M-1',
        people: 'Peter Marlowe and Anne Hale',
        abstract: 'Marriage of Peter Marlowe, husbandman, and Anne Hale, daughter of John Hale and Isabel Rook.',
        transcription: 'The fourteenth of November 1599 were married Peter Marlowe and Anne Hale, daughter of John Hale and Isabel Rook. Witnesses: Gaspard Ward and Bernard Rook.',
      },
    },
    {
      path: 'St Roch Parish (Marlow Green)/Baptisms/BAPTISM JOHN MARLOWE 1601.jpg',
      kind: 'image',
      describe: {
        type: 'baptism', date: '1601-03-02', folio: '41v', reference: 'DAM-SR/B-1',
        people: 'John Marlowe',
        abstract: 'Baptism of John, son of Peter Marlowe and Anne Hale. Godfather: Gaspard Ward.',
        transcription: 'The second of March 1601 was baptised John, son of Peter Marlowe and Anne Hale. Godfather: Gaspard Ward.',
      },
    },
    { path: 'St Roch Parish (Marlow Green)/Baptisms/BAPTISM MARY MARLOWE 1603.jpg', kind: 'image' },
    {
      path: 'St Roch Parish (Marlow Green)/Marriages/MARRIAGE JOHN MARLOWE AND ISABEL WARD 1625.jpg',
      kind: 'image',
      describe: {
        type: 'marriage', date: '1625-06-20', folio: '17v', reference: 'DAM-SR/M-2',
        people: 'John Marlowe and Isabel Ward',
        abstract: 'Marriage of John Marlowe, son of Peter Marlowe and Anne Hale, and Isabel Ward, daughter of Gaspard Ward.',
        transcription: 'The twentieth of June 1625 were married John Marlowe, son of Peter Marlowe and Anne Hale, and Isabel Ward, daughter of Gaspard Ward.',
      },
    },
    { path: 'St Roch Parish (Marlow Green)/Baptisms/BAPTISM PETER MARLOWE WARD 1627.jpg', kind: 'image' },
    { path: 'St Roch Parish (Marlow Green)/Baptisms/BAPTISM ANNE MARLOWE WARD 1630.jpg', kind: 'image' },
    { path: 'St Roch Parish (Marlow Green)/Baptisms/BAPTISM THOMAS WARD ROOK 1632.jpg', kind: 'image' },
    {
      path: 'St Roch Parish (Marlow Green)/Burials/BURIAL PETER MARLOWE 1640.jpg',
      kind: 'image',
      describe: {
        type: 'burial', date: '1640-01-09', folio: '88r', reference: 'DAM-SR/D-1',
        people: 'Peter Marlowe',
        abstract: 'Burial of Peter Marlowe, widower of Anne Hale. He left no will.',
        transcription: 'The ninth of January 1640 was buried Peter Marlowe, widower of Anne Hale. He made no will.',
      },
    },
    { path: 'St Roch Parish (Marlow Green)/Burials/BURIAL ANNE HALE 1652.jpg', kind: 'image' },
    // The same file, kept twice.
    {
      path: 'Working copies/MARRIAGE PETER MARLOWE AND ANNE HALE 1599.jpg',
      kind: 'image',
      copyOf: 'St Roch Parish (Marlow Green)/Marriages/MARRIAGE PETER MARLOWE AND ANNE HALE 1599.jpg',
    },
    {
      path: 'Censuses/CENSUS MARLOW GREEN 1841.pdf',
      kind: 'pdf',
      text: 'Census of Marlow Green, 1841. House 1: Roger Ward, husbandman, and his family. House 2: Rose Marlowe, widow.',
    },
    {
      path: 'Family papers/Letter from Rose Marlowe about the house.txt',
      kind: 'text',
      text: 'Marlow Green, 3 April 1862. Dear cousin: I write to tell you that the Marlowe house still stands, and that I have kept the parish books you asked me for.',
    },
    { path: 'Family papers/The Marlowe house.jpg', kind: 'image' },
    // Scans nobody has sorted yet: they wait in the review queue.
    { path: 'Family papers/BURIAL ISABEL WARD.jpg', kind: 'image' },
    { path: 'Family papers/JOHN MARLOWE 1650.jpg', kind: 'image' },
    { path: 'Family papers/IMG_4032.jpg', kind: 'image' },
  ],
};

const CONTENT: Record<DemoLanguage, Content> = { es: ES, en: EN };

/** Small, deterministic generator of numbers: the same name draws the same page. */
function seeded(text: string): () => number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/** A page of lines of ink on aged paper. */
async function page(name: string): Promise<Buffer> {
  const rand = seeded(name);
  const W = 900;
  const H = 1250;
  const paper = [236 - Math.floor(rand() * 14), 222 - Math.floor(rand() * 14), 192 - Math.floor(rand() * 20)];
  const strokes: string[] = [];

  // The heading, larger, and then the body in lines.
  for (let line = 0; line < 22; line++) {
    const y = 150 + line * 46 + (rand() - 0.5) * 6;
    const heading = line === 0;
    // The last lines of an entry are short.
    const width = heading ? 300 : line > 14 ? 160 + rand() * 300 : 620 + rand() * 90;
    const start = heading ? 300 : 110 + rand() * 14;
    let d = `M ${start.toFixed(1)} ${y.toFixed(1)}`;
    for (let x = start; x < start + width; ) {
      const step = 8 + rand() * 18;
      // Word gaps, now and then.
      if (rand() < 0.14) {
        x += 16 + rand() * 14;
        d += ` M ${x.toFixed(1)} ${(y + (rand() - 0.5) * 3).toFixed(1)}`;
        continue;
      }
      const amp = (heading ? 16 : 10) * (0.4 + rand());
      const cx = x + step / 2;
      d += ` Q ${cx.toFixed(1)} ${(y - amp).toFixed(1)} ${(x + step).toFixed(1)} ${(y + (rand() - 0.5) * 4).toFixed(1)}`;
      x += step;
    }
    strokes.push(
      `<path d="${d}" fill="none" stroke="#3b2a1d" stroke-opacity="${(0.62 + rand() * 0.3).toFixed(2)}" ` +
        `stroke-width="${heading ? 3.2 : 1.9}" stroke-linecap="round"/>`,
    );
  }

  // A stain and a fold, so that the adjustments have something to correct.
  const stain = `<ellipse cx="${200 + rand() * 500}" cy="${300 + rand() * 700}" rx="${90 + rand() * 80}" ry="${60 + rand() * 60}" fill="#8a6a3a" fill-opacity="0.10"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">` +
    `<rect width="${W}" height="${H}" fill="rgb(${paper.join(',')})"/>${stain}` +
    `<rect x="40" y="40" width="${W - 80}" height="${H - 80}" fill="none" stroke="#3b2a1d" stroke-opacity="0.18"/>` +
    `<line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#6b5438" stroke-opacity="0.12" stroke-width="3"/>` +
    `${strokes.join('')}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer();
}

/** A PDF holding one page of text, in the base font: enough to be read and searched. */
function pdf(text: string): Buffer {
  const lines = text.match(/.{1,70}(\s|$)/g) ?? [text];
  const clean = (s: string) =>
    s.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[()\\]/g, ' ').replace(/[^\x20-\x7e]/g, '');
  const content = `BT /F1 14 Tf 60 760 Td 20 TL ${lines.map((l) => `(${clean(l)}) Tj T*`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return String(at).padStart(10, '0');
  });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${o} 00000 n \n`).join('');
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

/** Writes the files of the demo archive into `root`. */
export async function writeDemoArchive(root: string, language: DemoLanguage): Promise<number> {
  const { items } = CONTENT[language];
  // What is a copy is written last, from what it copies.
  for (const item of [...items].sort((a, b) => Number(!!a.copyOf) - Number(!!b.copyOf))) {
    const target = join(root, item.path);
    await mkdir(dirname(target), { recursive: true });
    if (item.copyOf) await copyFile(join(root, item.copyOf), target);
    else if (item.kind === 'image') await writeFile(target, await page(item.path));
    else if (item.kind === 'pdf') await writeFile(target, pdf(item.text ?? ''));
    else await writeFile(target, item.text ?? '', 'utf8');
  }
  return items.length;
}

/**
 * What a person would have written by hand after the first visit: where it
 * came from, the scheme's reference codes, and the full description of a few
 * of the documents. The rest are left as the indexer read them, in the review
 * queue, which is what a new archive looks like.
 *
 * Call it after indexing.
 */
export function describeDemo(db: DB, language: DemoLanguage): void {
  const c = CONTENT[language];
  inTransaction(db, () => {
    const provenance = Number(
      db
        .prepare(
          `INSERT INTO provenance (name, source_archive, consulted_on, acquisition)
           VALUES (?, ?, '2024-07', 'own_photo')`,
        )
        .run(
          language === 'es' ? `${c.archive}, visita de julio de 2024` : `${c.archive}, visit of July 2024`,
          c.archive,
        ).lastInsertRowid,
    );

    // The fonds: the folder of the parish.
    db.prepare(
      `UPDATE unit SET level = 'fonds', reference_code = ?, creator = ?, scope_content = ?,
                       start_date = '1599', end_date = '1652'
       WHERE folder = ?`,
    ).run(c.fonds.reference, c.parish, c.fonds.scope, c.parish);

    // The provenance of a document is the one of its description.
    // Paths are stored the way the system writes them: with backslashes on Windows.
    const byPath = db.prepare("SELECT id FROM document WHERE REPLACE(path, '\\', '/') = ?");
    const insert = db.prepare(
      `INSERT INTO description (document_id, record_type, date, folio, people, place,
                                abstract, transcription, reference_code, creator, provenance_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of c.items) {
      const row = byPath.get(item.path) as { id: number } | undefined;
      if (!row) continue;
      const d = item.describe;
      if (!d) continue;
      insert.run(
        row.id, d.type, d.date, d.folio, d.people, c.place, d.abstract, d.transcription,
        d.reference, c.parish, provenance,
      );
    }
  });
}
