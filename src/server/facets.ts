/**
 * The filters of the archive, and what each list of the side browser holds
 * under them.
 *
 * Searching and the browser share one definition of "a document that passes
 * the filters". The browser asks for it leaving out its own dimension: with a
 * place chosen, the Places tab still has to offer the other places, with how
 * many documents each would give under everything else that is active.
 */

import type { DB } from './db.js';
import { placeIndex, placeKey } from './places.js';
import { PERSON_DOCUMENTS } from './people.js';
import { textQuery, type Vocabulary } from './search-query.js';
import { typeSql, yearSql, plausibleYearSql } from './effective.js';

export interface Filters {
  q?: string;
  type?: string;
  from?: string;
  to?: string;
  unit?: string;
  format?: string;
  tag?: string;
  century?: string;
  review?: string;
  person?: string;
  place?: string;
}

const KEYS: ReadonlyArray<keyof Filters> = [
  'q', 'type', 'from', 'to', 'unit', 'format', 'tag', 'century', 'review', 'person', 'place',
];

/** What a dimension of the browser leaves out of its own counts. */
export const OWN = {
  folders: ['unit'],
  recordTypes: ['type', 'century'],
  places: ['place'],
  people: ['person'],
  // Ticked tags narrow one another, so they count under each other.
  tags: [],
} as const;

/** The indexed words that fit a pattern, in names and descriptions or inside the documents. */
function vocabulary(db: DB): Vocabulary {
  return (glob, limit) =>
    (
      db
        .prepare(
          `SELECT term FROM (
             SELECT term, doc FROM search_vocab WHERE term GLOB ?1
             UNION ALL
             SELECT term, doc FROM document_search_vocab WHERE term GLOB ?1)
           GROUP BY term ORDER BY SUM(doc) DESC, term LIMIT ?2`,
        )
        .all(glob, limit) as Array<{ term: string }>
    ).map((r) => r.term);
}

/** The WHERE of the filters, with its values. `omit` leaves some dimensions out. */
export function buildFilter(
  db: DB,
  params: Filters,
  omit: ReadonlySet<string> = new Set(),
): { where: string; values: Array<string | number>; text: ReturnType<typeof textQuery> } {
  const { q, type, from, to, unit, format, tag, century, review, person, place } = params;
  const condiciones: string[] = ['d.present = 1'];
  const values: Array<string | number> = [];

  const text = q?.trim() ? textQuery(q, vocabulary(db)) : null;
  if (q?.trim()) {
    // Two places are searched: the file name, along with what was written
    // about the document, and the text inside it. A surname may appear only
    // in the body of a notarial record, never in the name.
    if (!text || text.none) {
      condiciones.push('0'); // nothing but punctuation, or a pattern nothing fits
    } else {
      if (text.described && text.contents) {
        condiciones.push(
          `(d.id IN (SELECT ref_id FROM search WHERE kind = 'document' AND search MATCH ?)
            OR d.id IN (SELECT document_id FROM document_search WHERE document_search MATCH ?))`,
        );
        values.push(text.described, text.contents);
      }
      // A word left out is left out wherever it is.
      if (text.excluded) {
        condiciones.push(
          `d.id NOT IN (SELECT ref_id FROM search WHERE kind = 'document' AND search MATCH ?)
           AND d.id NOT IN (SELECT document_id FROM document_search WHERE document_search MATCH ?)`,
        );
        values.push(text.excluded, text.excluded);
      }
    }
  }
  if (type && !omit.has('type')) {
    condiciones.push(`${typeSql()} = ?`);
    values.push(type);
  }
  const [firstYear, lastYear] = [Number.parseInt(from ?? '', 10), Number.parseInt(to ?? '', 10)];
  if (firstYear) {
    condiciones.push(`${yearSql()} >= ?`);
    values.push(firstYear);
  }
  if (lastYear) {
    condiciones.push(`${yearSql()} <= ?`);
    values.push(lastYear);
  }
  // A year outside what is plausible is a reference code: it is in no period.
  if (firstYear || lastYear) condiciones.push(plausibleYearSql());
  if (unit && !omit.has('unit')) {
    // What hangs off the subfolders is included: clicking a branch of the
    // tree is expected to show everything below it, not just that level.
    condiciones.push(`d.unit_id IN (
      WITH RECURSIVE rama(id) AS (
        SELECT ? UNION ALL
        SELECT u.id FROM unit u JOIN rama r ON u.parent_id = r.id
      ) SELECT id FROM rama)`);
    values.push(Number.parseInt(unit, 10));
  }
  // Several tags ('3,5') narrow the list: a document must carry all of them.
  for (const id of tag?.split(',') ?? []) {
    condiciones.push(
      'd.id IN (SELECT document_id FROM document_tag WHERE tag_id = ?)',
    );
    values.push(Number.parseInt(id, 10));
  }
  if (person && !omit.has('person')) {
    condiciones.push(`d.id IN (SELECT document_id FROM (${PERSON_DOCUMENTS}) WHERE person_id = ?)`);
    values.push(Number.parseInt(person, 10));
  }
  if (place && !omit.has('place')) {
    condiciones.push('d.id IN (SELECT value FROM json_each(?))');
    values.push(JSON.stringify([...(placeIndex(db).get(placeKey(place))?.documents ?? [])]));
  }
  if (century === 'none' && !omit.has('century')) {
    condiciones.push(`NOT ${plausibleYearSql()}`);
  } else if (century && !omit.has('century')) {
    const start = Number.parseInt(century, 10);
    condiciones.push(`${yearSql()} >= ? AND ${yearSql()} < ?`);
    values.push(start, start + 100);
  }
  if (review === '1') {
    condiciones.push("p.status = 'pending' AND p.confidence < 0.9");
  }
  if (format) {
    // Filtering is by format family, not by individual extension: someone
    // looking for images wants them all, be they .jpg, .jpeg or .png.
    const familias: Record<string, string[]> = {
      image: ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.tif', '.tiff', '.webp'],
      pdf: ['.pdf'],
      text: ['.txt', '.md'],
      html: ['.html', '.htm'],
      document: ['.doc', '.docx', '.odt', '.rtf'],
    };
    const exts = familias[format];
    if (exts) {
      condiciones.push(`d.extension IN (${exts.map(() => '?').join(',')})`);
      values.push(...exts);
    }
  }

  return { where: condiciones.join(' AND '), values, text };
}

/**
 * The documents that pass the filters, or null when none narrows anything:
 * then every list is just the whole archive and nothing has to be recounted.
 */
export function facetDocuments(
  db: DB,
  params: Filters,
  omit: ReadonlyArray<string> = [],
): Set<number> | null {
  const skip = new Set(omit);
  if (!KEYS.some((k) => !skip.has(k) && params[k])) return null;
  const { where, values } = buildFilter(db, params, skip);
  const rows = db
    .prepare(
      `SELECT d.id FROM document d
       LEFT JOIN suggestion p ON p.document_id = d.id
       LEFT JOIN description des ON des.document_id = d.id
       WHERE ${where}`,
    )
    .all(...values) as Array<{ id: number }>;
  return new Set(rows.map((r) => r.id));
}

/** The same set as a JSON list, to hand to SQL's json_each. */
export const idList = (docs: Set<number>): string => JSON.stringify([...docs]);
