/**
 * Database access.
 *
 * Uses the SQLite that ships with Node rather than a native module: this
 * avoids compiling on every install and keeps the container as simple as the
 * development environment.
 */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteUnitFolders } from '../indexer/folder-units.js';
import { rebuildSearch, SEARCH_INDEX_VERSION } from './search-index.js';
import { copyBeforeUpdate } from './backup.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export type DB = DatabaseSync;

/**
 * Opens the database and applies the schema. Idempotent: it can be called on
 * every start-up without losing data, because the schema uses
 * CREATE IF NOT EXISTS.
 *
 * A database from an earlier version is copied before anything in it changes.
 * If that copy fails, this throws and the database stays as it was.
 */
export function openDb(path: string, log: (message: string) => void = () => {}): DB {
  mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path);
  // SQLite's own default is to give up at once. The terminal commands write to
  // the same file while the server runs, so a lock is waited out rather than
  // turned into a save that fails.
  db.exec('PRAGMA busy_timeout = 5000');
  // With WAL, NORMAL syncs at checkpoint rather than on every commit. A power
  // cut can lose the last few seconds, never corrupt the database; in exchange
  // it avoids an fsync per write, which on a NAS (Btrfs) is the costly part.
  db.exec('PRAGMA synchronous = NORMAL');
  try {
    // A new database has nothing to lose yet.
    if (hasTable(db, 'document') && isOutdated(db)) {
      log('This version changes the database: copying it first');
      log(`The database as it was is in backups/${copyBeforeUpdate(db, path)}`);
    }
    db.exec(readFileSync(join(HERE, 'schema.sql'), 'utf8'));
    if (isOutdated(db)) inTransaction(db, () => migrate(db));
  } catch (e) {
    db.close();
    throw e;
  }

  return db;
}

/**
 * The columns introduced after their table. `CREATE TABLE IF NOT EXISTS`
 * leaves an existing table alone, so they have to be added by hand.
 */
const NEW_COLUMNS: Array<[table: string, column: string, type: string]> = [
  ['description', 'gramps_id', 'TEXT'],
  ['suggestion', 'name_2', 'TEXT'],
  ['suggestion', 'end_year', 'INTEGER'],
  // To be able to undo a review decision: when it was made, which batch it
  // belongs to and which fields the acceptance copied to the description.
  ['suggestion', 'decided_at', 'TEXT'],
  ['suggestion', 'batch', 'TEXT'],
  ['suggestion', 'copied', 'TEXT'],
  ['document_text', 'error', 'TEXT'],
  ['unit', 'folder', 'TEXT'],
  ['suggestion', 'place', 'TEXT'],
];

function hasTable(db: DB, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
}

/** Those a table lacks. A table that is not there yet will be created whole. */
function missingColumns(db: DB): typeof NEW_COLUMNS {
  const has = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?');
  return NEW_COLUMNS.filter(([table, column]) => hasTable(db, table) && !has.get(table, column));
}

/** People linked to a record in the column that `document_person` replaced. */
function hasOldRecordLinks(db: DB): boolean {
  return !!db.prepare('SELECT 1 FROM description WHERE gramps_id IS NOT NULL LIMIT 1').get();
}

/**
 * Whether `migrate` has something to do. Whatever is added there has to be
 * asked here too, or it is neither done nor copied before.
 */
function isOutdated(db: DB): boolean {
  return (
    !hasTable(db, 'setting') ||
    !hasTable(db, 'description') ||
    missingColumns(db).length > 0 ||
    hasOldRecordLinks(db) ||
    readSetting(db, 'unit_folders') === null ||
    readSetting(db, 'search_index') !== SEARCH_INDEX_VERSION
  );
}

/**
 * Brings a database from an earlier version up to date. It runs in a single
 * transaction: if anything fails, none of it is done.
 */
function migrate(db: DB): void {
  for (const [table, column, type] of missingColumns(db)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  if (hasOldRecordLinks(db)) moveRecordLinks(db);

  if (readSetting(db, 'unit_folders') === null) {
    noteUnitFolders(db);
    writeSetting(db, 'unit_folders', '1');
  }

  if (readSetting(db, 'search_index') !== SEARCH_INDEX_VERSION) {
    rebuildSearch(db);
    writeSetting(db, 'search_index', SEARCH_INDEX_VERSION);
  }
}

/**
 * Moves the single person a record used to hold to `document_person`. The old
 * column is emptied at the same time, so that a link removed later does not
 * come back at the next start.
 */
function moveRecordLinks(db: DB): void {
  db.exec(`
    INSERT OR IGNORE INTO person (gramps_id, name)
      SELECT DISTINCT gramps_id, gramps_id FROM description WHERE gramps_id IS NOT NULL;
    INSERT OR IGNORE INTO document_person (document_id, person_id)
      SELECT d.document_id, p.id
      FROM description d JOIN person p ON p.gramps_id = d.gramps_id;
    UPDATE description SET gramps_id = NULL WHERE gramps_id IS NOT NULL;
  `);
}

/** Reads a stored setting. */
export function readSetting(db: DB, key: string): string | null {
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

/** Stores a setting, overwriting the previous one. */
export function writeSetting(db: DB, key: string, value: string): void {
  db.prepare(
    'INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

/**
 * Runs a block inside a transaction. If anything fails, nothing is left half
 * done: this matters in the indexer, where one pass touches thousands of
 * rows.
 */
export function inTransaction<T>(db: DB, fn: () => T): T {
  // IMMEDIATE, not the deferred default: a block that reads before it writes
  // would otherwise fail, without waiting, if another process wrote in between.
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
