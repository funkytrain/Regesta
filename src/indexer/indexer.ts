/**
 * Indexer: walks the user's folders and records what it finds.
 *
 * The rule that governs this module: **it only reads**. It does not move,
 * rename or delete anything, and it writes nothing inside the indexed folder.
 * Thumbnails are generated in the application's data directory, never beside
 * the original.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat, mkdir } from 'node:fs/promises';
import { join, relative, extname, basename, sep } from 'node:path';
import sharp from 'sharp';
import type { DB } from '../server/db.js';
import { inTransaction } from '../server/db.js';
import { indexDocument } from '../server/search-index.js';
import { cameFromFolder, ensureUnitForFolder, pruneEmptyFolderUnits } from './folder-units.js';
import {
  parseName,
  readsAnything,
  isIgnorable,
  isSkippedFolder,
  inSkippedFolder,
  SKIPPED_FOLDER_NAMES,
  looksLikeCertificate,
} from './filename-parser.js';

export interface IndexOptions {
  /** Folder to walk. Treated as read-only. */
  root: string;
  /** Where to store generated thumbnails. Always outside `root`. */
  thumbnailDir: string;
  /** Generate thumbnails (slow the first time). */
  thumbnails?: boolean;
  /** Called with progress, so the user can be kept informed. */
  onProgress?: (seen: number, total: number, file: string) => void;
  /** Asked before each file: once it says yes, the sweep is abandoned. */
  cancelled?: () => boolean;
}

export interface IndexSummary {
  added: number;
  updated: number;
  moved: number;
  missing: number;
  errors: number;
  duplicates: number;
  total: number;
  ms: number;
}

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.webp', '.gif', '.bmp']);
const DOC_EXT = new Set([
  '.pdf', '.txt', '.doc', '.docx', '.odt', '.rtf', '.md', '.html', '.htm',
]);

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.rtf': 'application/rtf',
};

function isIndexable(ext: string): boolean {
  return IMAGE_EXT.has(ext) || DOC_EXT.has(ext);
}

/**
 * Content fingerprint. Read in chunks so that a 200 MB TIFF does not sit in
 * memory. SHA-256 truncated to 32 characters: enough to tell files apart
 * without storing needlessly long hashes.
 */
async function computeHash(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => h.update(chunk));
    stream.on('end', () => resolve(h.digest('hex').slice(0, 32)));
    stream.on('error', reject);
  });
}

/** Walks recursively and returns the indexable files. */
async function listFiles(root: string): Promise<string[]> {
  const found: string[] = [];

  async function descend(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable folder: skipped rather than aborting the pass
    }

    for (const e of entries) {
      if (isSkippedFolder(e.name)) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        await descend(path);
      } else if (e.isFile()) {
        if (isIgnorable(e.name)) continue;
        if (isIndexable(extname(e.name).toLowerCase())) found.push(path);
      }
    }
  }

  await descend(root);
  return found;
}

/**
 * Generates the thumbnail of an image. Returns the relative path, or null if
 * the format is not an image or reading fails: a missing thumbnail must never
 * stop a document from being indexed.
 */
async function makeThumbnail(
  source: string,
  hash: string,
  thumbnailDir: string,
): Promise<{ path: string; width: number; height: number } | null> {
  const ext = extname(source).toLowerCase();
  if (!IMAGE_EXT.has(ext)) return null;

  // They are spread across subfolders by the first two characters of the
  // hash: with 20,000 thumbnails in a single directory, the NAS file system
  // becomes slow.
  const sub = hash.slice(0, 2);
  const targetDir = join(thumbnailDir, sub);
  const name = `${hash}.webp`;
  const target = join(targetDir, name);

  try {
    await mkdir(targetDir, { recursive: true });
    const meta = await sharp(source).metadata();
    await sharp(source)
      .rotate() // honours the EXIF orientation of archive photographs
      .resize(400, 400, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(target);

    return {
      path: `${sub}/${name}`,
      width: meta.width ?? 0,
      height: meta.height ?? 0,
    };
  } catch {
    return null;
  }
}

/**
 * Whether files are still on disk, asked one by one but reading each folder
 * only once.
 *
 * Names are compared letter for letter: on Windows, opening 'a.jpg' also works
 * once it has been renamed to 'A.jpg', which is registered separately. And
 * only a folder that is not there counts as proof: one that cannot be read at
 * the moment says nothing about what it holds.
 */
function diskChecker(root: string): (relativePath: string) => Promise<boolean> {
  const folders = new Map<string, Promise<Map<string, 'file' | 'folder'> | 'gone' | 'unreadable'>>();

  const list = (dir: string) => {
    let names = folders.get(dir);
    if (!names) {
      names = readdir(dir, { withFileTypes: true }).then(
        (entries) =>
          new Map(
            entries.flatMap((e): Array<[string, 'file' | 'folder']> =>
              e.isDirectory() ? [[e.name, 'folder']] : e.isFile() ? [[e.name, 'file']] : [],
            ),
          ),
        (e: NodeJS.ErrnoException) =>
          e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'gone' : 'unreadable',
      );
      folders.set(dir, names);
    }
    return names;
  };

  return async (relativePath) => {
    const parts = relativePath.split(sep);
    let dir = root;
    for (const [i, part] of parts.entries()) {
      const names = await list(dir);
      if (names === 'gone') return false;
      if (names === 'unreadable') return true;
      if (names.get(part) !== (i === parts.length - 1 ? 'file' : 'folder')) return false;
      dir = join(dir, part);
    }
    return true;
  };
}

interface Registered {
  id: number;
  path: string;
  hash: string;
  bytes: number;
  mtime: string | null;
}

/** Whether the file at the path of a document still has the contents registered. */
async function stillHolds(root: string, d: Registered): Promise<boolean> {
  try {
    const path = join(root, d.path);
    const info = await stat(path);
    if (info.size !== d.bytes) return false;
    if (info.mtime.toISOString() === d.mtime) return true;
    return (await computeHash(path)) === d.hash;
  } catch {
    return true; // one that cannot be read now proves nothing
  }
}

/**
 * Finds the registered document a file has been moved or renamed from: same
 * content (hash), a different path, and that content no longer at the old
 * path. Returns null if this is a new file, or a copy: the original is still
 * there.
 *
 * That there is a file at the old path is not enough to call it a copy: when
 * the pages of a book are numbered again, each one takes the name another had.
 */
async function findMovedFrom(
  db: DB,
  root: string,
  hash: string,
  rel: string,
): Promise<Registered | null> {
  // The same contents as before under the same name: nothing has moved here.
  if (db.prepare('SELECT 1 FROM document WHERE path = ? AND hash = ?').get(rel, hash)) return null;

  const candidates = db
    .prepare(
      `SELECT id, path, hash, bytes, mtime FROM document
       WHERE hash = ? AND path != ? ORDER BY present ASC, id`,
    )
    .all(hash, rel) as unknown as Registered[];
  if (candidates.length === 0) return null;
  const isOnDisk = diskChecker(root);
  for (const c of candidates) {
    if (!(await isOnDisk(c.path)) || !(await stillHolds(root, c))) return c;
  }
  return null;
}

/** Where a document waits when another file has taken its name. */
const REPLACED = '(replaced)';

/**
 * Takes a document off its path, which now belongs to another one. Everything
 * written about it is kept, and it is recognised by its contents wherever they
 * turn up, like any other file that has moved.
 */
function setAsideReplaced(db: DB, d: { id: number; path: string }): void {
  db.prepare('UPDATE document SET path = ?, present = 0 WHERE id = ?').run(
    join(REPLACED, String(d.id), d.path),
    d.id,
  );
}

/** The path a document had before being set aside, or the one it has. */
function pathOnDisk(path: string): string {
  const parts = path.split(sep);
  return parts[0] === REPLACED ? parts.slice(2).join(sep) : path;
}

/** Points an existing document at its new path, keeping all its metadata. */
function adoptMoved(
  db: DB,
  id: number,
  f: {
    rel: string;
    name: string;
    ext: string;
    bytes: number;
    mtime: string;
    hash: string;
    thumbnail: string | null;
    width: number | null;
    height: number | null;
  },
): void {
  // The unit follows the folder only if it came from it: a document the user
  // placed elsewhere in the scheme stays where they put it.
  const before = db.prepare('SELECT path, name, unit_id FROM document WHERE id = ?').get(id) as {
    path: string;
    name: string;
    unit_id: number | null;
  };
  const unitId = cameFromFolder(db, pathOnDisk(before.path), before.unit_id)
    ? ensureUnitForFolder(db, f.rel)
    : before.unit_id;

  db.prepare(
    `UPDATE document
     SET path = ?, name = ?, extension = ?, mime = ?, bytes = ?, mtime = ?, hash = ?,
         thumbnail = COALESCE(?, thumbnail), width = COALESCE(?, width),
         height = COALESCE(?, height), unit_id = ?, present = 1, seen_at = datetime('now')
     WHERE id = ?`,
  ).run(
    f.rel,
    f.name,
    f.ext,
    MIME[f.ext] ?? null,
    f.bytes,
    f.mtime,
    f.hash,
    f.thumbnail,
    f.width,
    f.height,
    unitId,
    id,
  );
  if (before.name !== f.name) rereadName(db, id, f.name);
  indexDocument(db, id);
}

/**
 * Reading of the name: the suggested record the user will validate. It is
 * only attempted on what looks like a certificate; a screenshot or a journal
 * offprint would produce an invented record.
 */
function readName(db: DB, id: number, name: string): void {
  if (!looksLikeCertificate(name)) return;
  const parsed = parseName(name);
  if (!readsAnything(parsed)) return;
  db.prepare(
    `INSERT INTO suggestion
       (document_id, record_type, name, name_2, place, year, end_year, page, confidence, warnings)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    parsed.recordType,
    parsed.name,
    parsed.secondName,
    parsed.place,
    parsed.year,
    parsed.endYear,
    parsed.page,
    parsed.confidence,
    JSON.stringify(parsed.warnings),
  );
}

/**
 * Reads the name again after the file was renamed. Only while nobody has
 * settled what the document is: from then on, that is what counts.
 */
function rereadName(db: DB, id: number, name: string): void {
  const settled = db
    .prepare(
      `SELECT 1 FROM suggestion WHERE document_id = ?1 AND status <> 'pending'
       UNION ALL
       SELECT 1 FROM description
        WHERE document_id = ?1
          AND (record_type IS NOT NULL OR people IS NOT NULL OR date IS NOT NULL)`,
    )
    .get(id);
  if (settled) return;
  db.prepare('DELETE FROM suggestion WHERE document_id = ?').run(id);
  readName(db, id, name);
}

/**
 * Reads again the names nobody has settled yet.
 *
 * The reading is a pure function of the name and the profile, so when the
 * vocabulary improves ('CENSO' becomes a record type) what is still pending
 * should improve with it, without anyone renaming files. Only what is pending
 * is touched: whatever the user accepted, corrected or dismissed is theirs.
 * A name that no longer looks like a certificate, or of which nothing can be
 * read any more, leaves the queue, as if it had never entered. Returns how
 * many readings changed.
 *
 * With `dryRun` it only counts them: it is how the settings screen says what
 * a change of profile would do before it is made.
 */
export function refreshPendingReadings(
  db: DB,
  options: { dryRun?: boolean; inTransaction?: boolean } = {},
): number {
  const dryRun = options.dryRun === true;
  // SQLite does not nest transactions: a caller that has one open says so.
  const run = options.inTransaction ? <T>(fn: () => T): T => fn() : <T>(fn: () => T): T => inTransaction(db, fn);
  const rows = db
    .prepare(
      `SELECT s.id, s.document_id, d.name AS file, s.record_type, s.name, s.name_2, s.place,
              s.year, s.end_year, s.page, s.confidence, s.warnings
       FROM suggestion s JOIN document d ON d.id = s.document_id
       WHERE s.status = 'pending'
         AND NOT EXISTS (SELECT 1 FROM suggestion o
                         WHERE o.document_id = s.document_id AND o.status <> 'pending')
         AND NOT EXISTS (SELECT 1 FROM description de
                         WHERE de.document_id = s.document_id
                           AND (de.record_type IS NOT NULL OR de.people IS NOT NULL
                                OR de.date IS NOT NULL))`,
    )
    .all() as Array<{
    id: number;
    document_id: number;
    file: string;
    record_type: string | null;
    name: string | null;
    name_2: string | null;
    place: string | null;
    year: number | null;
    end_year: number | null;
    page: number | null;
    confidence: number;
    warnings: string | null;
  }>;

  let changed = 0;
  run(() => {
    const drop = db.prepare('DELETE FROM suggestion WHERE id = ?');
    const update = db.prepare(
      `UPDATE suggestion SET record_type = ?, name = ?, name_2 = ?, place = ?, year = ?,
              end_year = ?, page = ?, confidence = ?, warnings = ? WHERE id = ?`,
    );
    for (const r of rows) {
      const n = looksLikeCertificate(r.file) ? parseName(r.file) : null;
      if (!n || !readsAnything(n)) {
        if (!dryRun) drop.run(r.id);
        changed++;
        continue;
      }
      const warnings = JSON.stringify(n.warnings);
      if (
        n.recordType === r.record_type && n.name === r.name && n.secondName === r.name_2 &&
        n.place === r.place && n.year === r.year && n.endYear === r.end_year && n.page === r.page &&
        n.confidence === r.confidence && warnings === r.warnings
      ) {
        continue;
      }
      if (!dryRun) {
        update.run(
          n.recordType, n.name, n.secondName, n.place, n.year, n.endYear, n.page, n.confidence,
          warnings, r.id,
        );
      }
      changed++;
    }
  });
  return changed;
}

/** Where a document from another folder goes when its path is needed here. */
const OTHER_FOLDER = '(other folder)';

/**
 * After switching to another folder, makes room for its files.
 *
 * Documents are told apart by their path inside the folder, so a 'book.pdf'
 * in the new one took over the record of the 'book.pdf' in the old one. The
 * old one is set aside instead, off any path on disk, and with everything
 * written about it: on switching back, it is recognised by its contents, like
 * any other file that has moved.
 *
 * The same files in another place -- the archive moved to another disk, the
 * database to another machine -- are not another folder, and nothing is done.
 */
async function setAsideOtherFolder(db: DB, root: string): Promise<void> {
  const last = db.prepare('SELECT root FROM index_run ORDER BY id DESC LIMIT 1').get() as
    | { root: string }
    | undefined;
  if (!last || last.root === root) return;

  const clashes: Array<Registered & { size: number; changed: string }> = [];
  for (const d of db
    .prepare('SELECT id, path, hash, bytes, mtime FROM document')
    .all() as unknown as Registered[]) {
    const info = await stat(join(root, d.path)).catch(() => null);
    if (info?.isFile()) clashes.push({ ...d, size: info.size, changed: info.mtime.toISOString() });
  }

  const isSame = async (d: (typeof clashes)[number]): Promise<boolean> => {
    if (d.bytes !== d.size) return false;
    if (d.mtime === d.changed) return true;
    // One that cannot be read now is left alone.
    return (await computeHash(join(root, d.path)).catch(() => d.hash)) === d.hash;
  };

  // A sample settles whether it is the same archive, without reading it whole.
  const step = Math.max(1, Math.floor(clashes.length / 200));
  const sample = clashes.filter((_, i) => i % step === 0);
  let same = 0;
  for (const d of sample) if (await isSame(d)) same++;
  if (same * 2 > sample.length) return;

  const others: typeof clashes = [];
  for (const d of clashes) if (!(await isSame(d))) others.push(d);
  inTransaction(db, () => {
    const move = db.prepare('UPDATE document SET path = ?, present = 0 WHERE id = ?');
    for (const d of others) move.run(join(OTHER_FOLDER, String(d.id), d.path), d.id);
  });
}

interface Outcome {
  id: number;
  outcome: 'unchanged' | 'updated' | 'moved' | 'added';
  isCopy: boolean;
  /** The document that had this path until now, if another one has taken it. */
  replaced?: number;
}

/** Whether a file has other contents, or may have, than those under its name. */
function hasChanged(db: DB, rel: string, info: { size: number; mtime: Date }): boolean {
  const d = db.prepare('SELECT bytes, mtime FROM document WHERE path = ?').get(rel) as
    | { bytes: number; mtime: string | null }
    | undefined;
  return d !== undefined && (d.bytes !== info.size || d.mtime !== info.mtime.toISOString());
}

/**
 * Brings up to date what is registered about one file. Returns its document
 * and what happened to it.
 */
async function registerFile(
  db: DB,
  root: string,
  absolute: string,
  info: { size: number; mtime: Date },
  /** Null to leave the thumbnails for later. */
  thumbnailDir: string | null,
  /** The fingerprint, if it has been worked out already. */
  knownHash?: string,
): Promise<Outcome> {
  const rel = relative(root, absolute);
  const name = basename(absolute);
  const ext = extname(name).toLowerCase();
  const mtime = info.mtime.toISOString();

  const existing = db
    .prepare('SELECT id, bytes, mtime, present FROM document WHERE path = ?')
    .get(rel) as { id: number; bytes: number; mtime: string; present: number } | undefined;

  // If size and timestamp match, the content has not changed: this avoids
  // re-reading the whole file, which is the expensive part of a pass. Nothing
  // is written either: one UPDATE per file, each in its own transaction and
  // with its own fsync, multiplied the writes of a sweep that found no
  // changes by thousands.
  if (existing && existing.bytes === info.size && existing.mtime === mtime) {
    if (!existing.present) {
      db.prepare('UPDATE document SET present = 1 WHERE id = ?').run(existing.id);
    }
    return { id: existing.id, outcome: 'unchanged', isCopy: false };
  }

  const hash = knownHash ?? (await computeHash(absolute));
  // Is this a file the user has moved? It may have taken the name of another.
  const movedFrom = await findMovedFrom(db, root, hash, rel);

  const m = thumbnailDir === null ? null : await makeThumbnail(absolute, hash, thumbnailDir);
  const thumbnail = m?.path ?? null;
  const width = m?.width ?? null;
  const height = m?.height ?? null;

  return inTransaction(db, () => {
    // Looked up again: the sweep and the watcher may be at the same file, and
    // the other one may have finished in the meantime.
    const here = db.prepare('SELECT id, path, hash FROM document WHERE path = ?').get(rel) as
      | { id: number; path: string; hash: string }
      | undefined;
    const from =
      movedFrom &&
      here?.hash !== hash &&
      db.prepare('SELECT 1 FROM document WHERE id = ? AND path = ?').get(movedFrom.id, movedFrom.path)
        ? movedFrom
        : null;

    if (from) {
      if (here) setAsideReplaced(db, here);
      adoptMoved(db, from.id, {
        rel, name, ext, bytes: info.size, mtime, hash, thumbnail, width, height,
      });
      return { id: from.id, outcome: 'moved', isCopy: false, replaced: here?.id };
    }

    if (here) {
      // The thumbnail there was shows the old contents: better none, and the
      // browser makes that of a PDF again. Only if they are the same it stays.
      const kept = here.hash === hash ? 1 : 0;
      db.prepare(
        `UPDATE document
         SET hash = ?, bytes = ?, mtime = ?, mime = ?,
             thumbnail = COALESCE(?, CASE WHEN ? THEN thumbnail END),
             width = COALESCE(?, CASE WHEN ? THEN width END),
             height = COALESCE(?, CASE WHEN ? THEN height END),
             present = 1, seen_at = datetime('now')
         WHERE id = ?`,
      ).run(hash, info.size, mtime, MIME[ext] ?? null, thumbnail, kept, width, kept, height, kept, here.id);
      indexDocument(db, here.id);
      return { id: here.id, outcome: 'updated', isCopy: false };
    }

    const isCopy = Boolean(db.prepare('SELECT 1 FROM document WHERE hash = ?').get(hash));
    const unitId = ensureUnitForFolder(db, rel);
    const r = db
      .prepare(
        `INSERT INTO document
           (path, name, extension, mime, bytes, hash, width, height, thumbnail, mtime, unit_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(rel, name, ext, MIME[ext] ?? null, info.size, hash, width, height, thumbnail, mtime, unitId);
    const id = Number(r.lastInsertRowid);

    readName(db, id, name);
    // Every document is searchable, whether it has a record or not.
    indexDocument(db, id);
    return { id, outcome: 'added', isCopy };
  });
}

/**
 * Brings up to date the files whose contents changed under a name already
 * registered. They have to be looked at together, once the new names are in.
 *
 * Such a file was either edited, and then it is the same document, or it is
 * another one that took the name: pages numbered again, two names swapped.
 * One by one they cannot be told apart. If 'page 1' is a new image, only
 * finding its old contents in 'page 2' says that its description goes there.
 */
export async function settleChanged(
  db: DB,
  root: string,
  files: Iterable<string>,
  op: {
    thumbnailDir: string | null;
    onSettled?: (absolute: string, r: Outcome) => void;
    onError?: (absolute: string, e: unknown) => void;
    cancelled?: () => boolean;
  },
): Promise<void> {
  type Changed = { absolute: string; info: { size: number; mtime: Date }; hash: string };
  const attempt = async (absolute: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      op.onError?.(absolute, e);
    }
  };
  const register = (f: Changed): Promise<void> =>
    attempt(f.absolute, async () => {
      const r = await registerFile(db, root, f.absolute, f.info, op.thumbnailDir, f.hash);
      op.onSettled?.(f.absolute, r);
    });

  const changed: Changed[] = [];
  for (const absolute of files) {
    if (op.cancelled?.()) return;
    await attempt(absolute, async () => {
      const info = await stat(absolute);
      changed.push({ absolute, info, hash: await computeHash(absolute) });
    });
  }

  // What has moved goes first. Whoever is left under its own name was edited.
  const edited: Changed[] = [];
  for (const f of changed) {
    if (op.cancelled?.()) return;
    await attempt(f.absolute, async () => {
      if (await findMovedFrom(db, root, f.hash, relative(root, f.absolute))) await register(f);
      else edited.push(f);
    });
  }
  for (const f of edited) {
    if (op.cancelled?.()) return;
    await register(f);
  }
}

/**
 * Forgets the thumbnails of PDFs that show what they no longer hold, which
 * earlier versions kept. They are named after the contents they were made of.
 */
function forgetOldThumbnails(db: DB): void {
  db.exec(`UPDATE document SET thumbnail = NULL
           WHERE extension = '.pdf' AND thumbnail <> substr(hash, 1, 2) || '/' || hash || '.webp'`);
}

/**
 * Walks the root and brings the database up to date.
 *
 * A file that is no longer on disk is not deleted: it is flagged
 * `present = 0`. A disconnected drive or a dropped network share must not
 * destroy years of description.
 */
export async function index(db: DB, op: IndexOptions): Promise<IndexSummary> {
  const t0 = Date.now();
  const summary: IndexSummary = {
    added: 0,
    updated: 0,
    moved: 0,
    missing: 0,
    errors: 0,
    duplicates: 0,
    total: 0,
    ms: 0,
  };

  await setAsideOtherFolder(db, op.root);
  forgetOldThumbnails(db);

  const run = db
    .prepare('INSERT INTO index_run (root) VALUES (?)')
    .run(op.root);
  const runId = Number(run.lastInsertRowid);

  const files = await listFiles(op.root);
  summary.total = files.length;

  const seen = new Set<string>();
  const thumbnailDir = op.thumbnails === false ? null : op.thumbnailDir;
  /** Left for the end, when it is known where everything else is. */
  const changed: string[] = [];
  /** Documents whose name was taken by another. */
  const replaced = new Set<number>();
  const count = (absolute: string, r: Outcome): void => {
    seen.add(relative(op.root, absolute));
    if (r.outcome !== 'unchanged') summary[r.outcome]++;
    if (r.isCopy) summary.duplicates++;
    if (r.replaced !== undefined) replaced.add(r.replaced);
  };

  let complete = true;
  for (let i = 0; i < files.length; i++) {
    if (op.cancelled?.()) {
      complete = false;
      break;
    }
    const absolute = files[i]!;
    const rel = relative(op.root, absolute);
    op.onProgress?.(i + 1, files.length, rel);

    try {
      const info = await stat(absolute);
      if (hasChanged(db, rel, info)) changed.push(absolute);
      else count(absolute, await registerFile(db, op.root, absolute, info, thumbnailDir));
    } catch {
      summary.errors++;
    }
  }

  if (complete) {
    await settleChanged(db, op.root, changed, {
      thumbnailDir,
      cancelled: op.cancelled,
      onSettled: count,
      onError: () => summary.errors++,
    });
    if (op.cancelled?.()) complete = false;
  }

  // The ones replaced whose own contents did not turn up anywhere.
  const aside = db.prepare('SELECT 1 FROM document WHERE id = ? AND present = 0');
  for (const id of replaced) if (aside.get(id)) summary.missing++;

  // Whatever was registered and no longer appears on disk is flagged missing.
  // Not being in the list is not enough: it was made when the sweep started,
  // so a file copied since then (and already registered by the watcher) would
  // vanish from the application until the next one.
  // A sweep abandoned half way has seen too little to tell.
  const registered = (
    complete ? db.prepare('SELECT id, path FROM document WHERE present = 1').all() : []
  ) as Array<{ id: number; path: string }>;
  const isOnDisk = diskChecker(op.root);
  const gone: typeof registered = [];
  for (const d of registered) {
    if (seen.has(d.path)) continue;
    if (inSkippedFolder(d.path) || !(await isOnDisk(d.path))) gone.push(d);
  }

  inTransaction(db, () => {
    // The path is checked too: the watcher may have just recorded that the
    // document moved.
    const flag = db.prepare('UPDATE document SET present = 0 WHERE id = ? AND path = ?');
    for (const d of gone) summary.missing += Number(flag.run(d.id, d.path).changes);
  });

  if (complete) pruneEmptyFolderUnits(db);
  refreshPendingReadings(db);

  summary.ms = Date.now() - t0;

  db.prepare(
    `UPDATE index_run
     SET finished_at = datetime('now'), added = ?, updated = ?,
         moved = ?, missing = ?, errors = ?, detail = ?
     WHERE id = ?`,
  ).run(
    summary.added,
    summary.updated,
    summary.moved,
    summary.missing,
    summary.errors,
    JSON.stringify(summary),
    runId,
  );

  return summary;
}

/**
 * Indexes a single file, without walking the whole tree.
 *
 * The watcher uses it when something appears or changes in the folders:
 * going over thousands of files every time one is copied would be absurd.
 *
 * Returns the document identifier, or null if the file is not indexable or is
 * already gone. With `later`, a file whose contents changed under the same
 * name is handed to it instead, to be settled along with the others.
 */
export async function indexOne(
  db: DB,
  root: string,
  absolutePath: string,
  thumbnailDir: string,
  later?: (absolutePath: string) => void,
): Promise<number | null> {
  const name = basename(absolutePath);
  const ext = extname(name).toLowerCase();
  if (isIgnorable(name) || !isIndexable(ext)) return null;
  // The sweep never goes into these folders, but a stray watcher event could
  // reach this far: that is how thousands of #snapshot copies got in.
  if (inSkippedFolder(relative(root, absolutePath))) return null;

  let info;
  try {
    info = await stat(absolutePath);
  } catch {
    return null; // it vanished between the notification and the read
  }
  if (!info.isFile()) return null;
  if (later && hasChanged(db, relative(root, absolutePath), info)) {
    later(absolutePath);
    return null;
  }

  return (await registerFile(db, root, absolutePath, info, thumbnailDir)).id;
}

/**
 * Removes documents that should never have got in: those inside skipped
 * folders, above all the copies in Synology snapshots.
 *
 * Every snapshot has new paths, so each one added thousands of duplicate
 * documents and suggestions to review that never went away.
 *
 * Only what carries no work of the user's is deleted. If someone described,
 * tagged or reviewed one of those copies, it is kept (as missing) and counted,
 * so nothing is lost silently.
 */
export function purgeSkippedFolders(db: DB): {
  deleted: number;
  kept: number;
  units: number;
} {
  const rows = db.prepare('SELECT id, path FROM document').all() as Array<{
    id: number;
    path: string;
  }>;
  const candidates = rows.filter((r) => inSkippedFolder(r.path)).map((r) => r.id);
  const result = { deleted: 0, kept: 0, units: 0 };
  if (candidates.length === 0) return result;

  const hasWork = db.prepare(
    `SELECT
       EXISTS (SELECT 1 FROM description WHERE document_id = :id)
       OR EXISTS (SELECT 1 FROM entry WHERE document_id = :id)
       OR EXISTS (SELECT 1 FROM document_tag WHERE document_id = :id)
       OR EXISTS (SELECT 1 FROM suggestion WHERE document_id = :id AND status <> 'pending')
       OR EXISTS (SELECT 1 FROM document WHERE id = :id AND provenance_id IS NOT NULL)
       AS work`,
  );

  inTransaction(db, () => {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS purge (id INTEGER PRIMARY KEY)');
    db.exec('DELETE FROM purge');
    const mark = db.prepare('INSERT INTO purge (id) VALUES (?)');
    const keep = db.prepare('UPDATE document SET present = 0 WHERE id = ?');
    for (const id of candidates) {
      if ((hasWork.get({ id }) as { work: number }).work) {
        keep.run(id);
        result.kept++;
      } else {
        mark.run(id);
        result.deleted++;
      }
    }

    // In bulk: the search tables are FTS, with no index on the id, and
    // deleting row by row would scan them whole every time. They have no
    // foreign key either, so nothing cascades into them.
    db.exec(`DELETE FROM search WHERE kind = 'document' AND ref_id IN (SELECT id FROM purge)`);
    db.exec('DELETE FROM document_search WHERE document_id IN (SELECT id FROM purge)');
    // Suggestions and extracted text do cascade.
    db.exec('DELETE FROM document WHERE id IN (SELECT id FROM purge)');
    db.exec('DELETE FROM purge');

    // The snapshot folders also created units in the arrangement. They are
    // removed from the leaves upwards, and only once empty.
    const deleteEmptyLeaves = db.prepare(
      `WITH RECURSIVE branch(id) AS (
         SELECT id FROM unit WHERE title IN (${SKIPPED_FOLDER_NAMES.map(() => '?').join(', ')})
         UNION SELECT u.id FROM unit u JOIN branch b ON u.parent_id = b.id
       )
       DELETE FROM unit
       WHERE id IN branch
         AND NOT EXISTS (SELECT 1 FROM unit c WHERE c.parent_id = unit.id)
         AND NOT EXISTS (SELECT 1 FROM document d WHERE d.unit_id = unit.id)`,
    );
    for (;;) {
      const n = Number(deleteEmptyLeaves.run(...SKIPPED_FOLDER_NAMES).changes);
      if (n === 0) break;
      result.units += n;
    }
  });

  return result;
}

/** Flags a document as missing because its file is no longer on disk. */
export function markMissing(db: DB, root: string, absolutePath: string): void {
  const rel = relative(root, absolutePath);
  // Nothing is deleted: a disconnected drive must not destroy years of
  // description.
  db.prepare('UPDATE document SET present = 0 WHERE path = ?').run(rel);
}

/** Groups of files with identical content. */
export function findDuplicates(db: DB): Array<{ hash: string; paths: string[] }> {
  const rows = db
    .prepare(
      `SELECT hash, GROUP_CONCAT(path, '|') AS paths
       FROM document WHERE present = 1
       GROUP BY hash HAVING COUNT(*) > 1
       ORDER BY COUNT(*) DESC`,
    )
    .all() as Array<{ hash: string; paths: string }>;

  return rows.map((r) => ({ hash: r.hash, paths: r.paths.split('|') }));
}
