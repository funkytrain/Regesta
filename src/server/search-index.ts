/**
 * What can be found about a document from the search box.
 *
 * The indexer and the description form both used to write this, each with the
 * half it knew: describing a document dropped the names read from its file,
 * and moving the file dropped the description. Hence a single definition,
 * always built from everything the database holds about the document.
 */

import type { DB } from './db.js';
import { matchKey } from '../indexer/filename-parser.js';

/**
 * Raise it when what gets indexed changes: databases written by an earlier
 * version are then indexed again on opening.
 */
export const SEARCH_INDEX_VERSION = '4';

type Row = Record<string, string | null> & { id: number; path: string };

const ROWS = `
  SELECT d.id, d.path, COALESCE(NULLIF(des.title, ''), d.name) AS title,
         (SELECT GROUP_CONCAT(COALESCE(p.name, '') || ' ' || COALESCE(p.name_2, ''), ' ')
            FROM suggestion p WHERE p.document_id = d.id) AS read_names,
         (SELECT GROUP_CONCAT(CONCAT_WS(' ', e.abstract, e.transcription, e.notes, e.folio, l.name), ' ')
            FROM entry e LEFT JOIN place l ON l.id = e.place_id
           WHERE e.document_id = d.id) AS entries,
         (SELECT GROUP_CONCAT(pe.name, ' ') FROM person pe WHERE pe.id IN (
            SELECT person_id FROM document_person WHERE document_id = d.id
            UNION ALL
            SELECT v.person_id FROM link v JOIN entry e ON e.id = v.entry_id
             WHERE e.document_id = d.id)) AS linked_people,
         des.title AS described_title, des.people, des.place, des.abstract,
         des.transcription, des.notes, des.creator, des.reference_code, des.folio
  FROM document d LEFT JOIN description des ON des.document_id = d.id`;

function insert(db: DB, row: Row): void {
  // The names read from the file stay even when People says otherwise: the
  // file is still called that, and whoever remembers it will look for it.
  const words = [
    row.read_names, row.described_title, row.people, row.place, row.abstract,
    row.transcription, row.notes, row.creator, row.reference_code, row.folio, row.entries,
    row.linked_people,
  ]
    .filter(Boolean)
    .join(' ');

  // Alongside the literal text goes its match key, so that 'Isabel' also
  // finds the 'Ysabel' spellings.
  db.prepare(
    "INSERT INTO search (rowid, title, text, kind, ref_id) VALUES (?, ?, ?, 'document', ?)",
  ).run(
    row.id,
    row.title ?? '',
    `${row.path} ${words} ${matchKey(words)}`,
    row.id,
  );
}

/**
 * Brings up to date what can be found about one document. To be called after
 * changing its description, any of its entries or who is linked to it.
 */
export function indexDocument(db: DB, id: number): void {
  // By rowid, the only column a full-text table is not read whole for.
  db.prepare('DELETE FROM search WHERE rowid = ?').run(id);
  const row = db.prepare(`${ROWS} WHERE d.id = ?`).get(id) as Row | undefined;
  if (row) insert(db, row);
}

/** Indexes every document again. Must run inside a transaction. */
export function rebuildSearch(db: DB): void {
  db.exec('DELETE FROM search');
  for (const row of db.prepare(ROWS).all() as Row[]) insert(db, row);

  // The text inside the documents, which is already extracted.
  db.exec(`
    DELETE FROM document_search;
    INSERT INTO document_search (rowid, text, document_id)
      SELECT document_id, text, document_id FROM document_text
       WHERE no_text_layer = 0 AND error IS NULL;`);
}
