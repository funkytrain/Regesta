/** The people who appear in the documents. */

import type { DB } from './db.js';
import { inTransaction } from './db.js';
import { matchKey } from '../indexer/filename-parser.js';
import { typeSql } from './effective.js';
import { indexDocument } from './search-index.js';

/** Which person is linked to which document, by either of the two routes. */
export const PERSON_DOCUMENTS = `
  SELECT person_id, document_id FROM document_person
  UNION
  SELECT v.person_id, a.document_id
    FROM link v JOIN entry a ON a.id = v.entry_id`;

/**
 * Who is on the record of a document: added there by hand, or linked to the
 * whole document from the People screen, which goes through an entry with no
 * region of its own. People of an entry marked over the image stay with it.
 * One row per person and document; `via` and `n` give the order.
 */
export const RECORD_PEOPLE = `
  SELECT document_id, person_id, MIN(via) AS via, MIN(n) AS n FROM (
    SELECT document_id, person_id, 0 AS via, rowid AS n FROM document_person
    UNION ALL
    SELECT a.document_id, v.person_id, 1, v.id
      FROM link v JOIN entry a ON a.id = v.entry_id
     WHERE a.crop_x IS NULL
  )
  GROUP BY document_id, person_id`;

export const CERTAINTIES = ['certain', 'probable', 'uncertain'];

/**
 * The people on the record of a document: those of the tree (with a Gramps
 * id) and those that exist only in Regesta (gramps_id null).
 */
export function linkedPeople(
  db: DB,
  document: number,
): Array<{ id: number; name: string; gramps_id: string | null }> {
  return db
    .prepare(
      `SELECT pe.id, pe.name, pe.gramps_id FROM (${RECORD_PEOPLE}) r
       JOIN person pe ON pe.id = r.person_id
       WHERE r.document_id = ? ORDER BY r.via, r.n`,
    )
    .all(document) as Array<{ id: number; name: string; gramps_id: string | null }>;
}

/**
 * Records that a person appears in a document.
 *
 * The link hangs from the entry that stands for the whole document, which is
 * created if there is none. Returns whether it was saved.
 */
export function linkPerson(
  db: DB,
  document: number,
  grampsId: string,
  name: string,
  role?: string,
  certainty?: string,
): boolean {
  const doc = db
    .prepare(
      `SELECT ${typeSql('de')} AS record_type,
              COALESCE(de.date, CAST(p.year AS TEXT)) AS date
       FROM document d
       LEFT JOIN suggestion p ON p.document_id = d.id
       LEFT JOIN description de ON de.document_id = d.id
       WHERE d.id = ?`,
    )
    .get(document) as { record_type: string | null; date: string | null } | undefined;
  if (!doc) return false;

  let entry = db
    .prepare('SELECT id FROM entry WHERE document_id = ? AND crop_x IS NULL ORDER BY id LIMIT 1')
    .get(document) as { id: number } | undefined;
  if (!entry) {
    const res = db
      .prepare('INSERT INTO entry (document_id, record_type, date) VALUES (?, ?, ?)')
      .run(document, doc.record_type, doc.date);
    entry = { id: Number(res.lastInsertRowid) };
  }

  const personId = ensurePerson(db, name, grampsId);
  db.prepare(
    `INSERT INTO link (person_id, entry_id, role, certainty) VALUES (?, ?, ?, ?)
     ON CONFLICT(person_id, entry_id, role) DO UPDATE SET certainty = excluded.certainty`,
  ).run(personId, entry.id, role ?? 'other', certainty ?? 'probable');
  indexDocument(db, document);
  return true;
}

/** Brings up to date the search of every document where a person appears. */
function indexDocumentsOf(db: DB, person: number): void {
  const theirs = db
    .prepare(`SELECT document_id FROM (${PERSON_DOCUMENTS}) WHERE person_id = ?`)
    .all(person) as Array<{ document_id: number }>;
  for (const d of theirs) indexDocument(db, d.document_id);
}

/**
 * Takes from the tree the names corrected there since each person was linked.
 * Whoever is no longer in it, or has no name, keeps the one they had.
 */
export function takeNamesFromTree(db: DB, tree: Array<{ gramps_id: string; name: string }>): void {
  const inTree = new Map(tree.map((p) => [p.gramps_id, p.name.trim()]));
  const known = db
    .prepare('SELECT id, gramps_id, name, match_key FROM person WHERE gramps_id IS NOT NULL')
    .all() as Array<{ id: number; gramps_id: string; name: string; match_key: string | null }>;
  const update = db.prepare('UPDATE person SET name = ?, match_key = ? WHERE id = ?');

  inTransaction(db, () => {
    for (const p of known) {
      const name = inTree.get(p.gramps_id);
      if (!name) continue;
      const key = matchKey(name);
      if (name === p.name && key === p.match_key) continue;
      update.run(name, key, p.id);
      if (name !== p.name) indexDocumentsOf(db, p.id);
    }
  });
}

/**
 * Returns the person corresponding to a name, creating them if needed.
 *
 * Where there is a Gramps identifier it takes precedence: it is the same
 * person even if the document calls them something else, and the document's
 * spelling is stored as a variant. Without an identifier, matching is by
 * normalised name, which is all that can be asserted about a godparent who
 * appears only once.
 */
export function ensurePerson(db: DB, name: string, grampsId: string | null): number {
  const limpio = name.trim();
  const clave = matchKey(limpio);

  if (grampsId) {
    const before = db.prepare('SELECT id, name FROM person WHERE gramps_id = ?').get(grampsId) as
      | { id: number; name: string }
      | undefined;
    db.prepare(
      `INSERT INTO person (gramps_id, name, match_key) VALUES (?, ?, ?)
       ON CONFLICT(gramps_id) DO UPDATE SET name = excluded.name, match_key = excluded.match_key`,
    ).run(grampsId, limpio, clave);
    // Corrected in the tree: their other documents are found by the new name.
    if (before && before.name !== limpio) indexDocumentsOf(db, before.id);
    // The rowid of the statement is useless: when the ON CONFLICT updates
    // instead of inserting, it carries over the one from the connection's
    // last insert, which may belong to another table.
    return (db.prepare('SELECT id FROM person WHERE gramps_id = ?').get(grampsId) as { id: number })
      .id;
  }

  // With no Gramps identifier, only someone who also lacks one is reused:
  // treating a name match against someone in the tree as good would assert
  // an identity nobody has verified.
  const existente = db
    .prepare('SELECT id FROM person WHERE match_key = ? AND gramps_id IS NULL LIMIT 1')
    .get(clave) as { id: number } | undefined;
  if (existente) {
    db.prepare('INSERT OR IGNORE INTO name_variant (person_id, spelling) VALUES (?, ?)').run(
      existente.id,
      limpio,
    );
    return existente.id;
  }

  const res = db
    .prepare('INSERT INTO person (name, match_key) VALUES (?, ?)')
    .run(limpio, clave);
  return Number(res.lastInsertRowid);
}
