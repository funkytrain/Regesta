/**
 * Reads the text inside the documents, so that it can be searched.
 *
 * It is far slower than indexing the files, so it goes on in the background,
 * one document at a time, after each sweep and each time a file is copied.
 * `npm run index-text` does the same by hand.
 */

import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { DB } from '../server/db.js';
import { inTransaction } from '../server/db.js';
import { extractText } from './extract-text.js';

const EXTRACTABLE = ['.pdf', '.docx', '.txt', '.md', '.html', '.htm'];

/**
 * What is noted about a document while it is being read. Should it still be
 * there later, reading it took the whole process down: a huge PDF can use up
 * the memory of the container. Left alone, it would do so again on every
 * start, so it is only tried once more when asked for by hand.
 */
const INTERRUPTED = 'interrupted';

/**
 * Largest file whose text is read, in MB. Each one is loaded whole into memory
 * (and PDF.js makes further copies), so a 1.7 GB scanned book used up the 2 GB
 * of a container and the system killed the whole server. A file this large is
 * practically always a scan, with no text layer to find anyway.
 */
function maxReadableBytes(): number {
  const mb = Number(process.env.REGESTA_MAX_TEXT_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 300) * 1024 * 1024;
}

export interface PendingText {
  id: number;
  path: string;
  extension: string;
  hash: string;
}

/**
 * Documents whose text has not been read, or whose file has changed since,
 * smallest first. `retry` adds the ones that could not be read, and `redo`
 * all of them.
 */
export function pendingTexts(db: DB, { retry = false, redo = false } = {}): PendingText[] {
  const wanted = ['t.document_id IS NULL', 't.hash <> d.hash'];
  if (retry) wanted.push('t.error IS NOT NULL');
  if (redo) wanted.push('1');
  return db
    .prepare(
      `SELECT d.id, d.path, d.extension, d.hash
       FROM document d LEFT JOIN document_text t ON t.document_id = d.id
       WHERE d.present = 1
         AND d.extension IN (${EXTRACTABLE.map(() => '?').join(', ')})
         AND (${wanted.join(' OR ')})
       ORDER BY d.bytes, d.id`,
    )
    .all(...EXTRACTABLE) as unknown as PendingText[];
}

/** How many documents could not be read. */
export function unreadableTexts(db: DB): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM document_text t JOIN document d ON d.id = t.document_id
         WHERE t.error IS NOT NULL AND d.present = 1`,
      )
      .get() as { n: number }
  ).n;
}

/** Forgets that a document was being read, so that it is tried again. */
function forget(db: DB, id: number): void {
  db.prepare('DELETE FROM document_text WHERE document_id = ? AND error = ?').run(id, INTERRUPTED);
}

/**
 * - `read`: its text can now be searched.
 * - `no-text`: a scan with no text layer; it would need OCR.
 * - `failed`: the file is damaged or locked with a password.
 * - `unavailable`: the file could not be opened; nothing is noted.
 * - `cancelled`: nobody is waiting for it any more.
 */
export type Reading = 'read' | 'no-text' | 'failed' | 'unavailable' | 'cancelled';

export async function readText(
  db: DB,
  root: string,
  d: PendingText,
  cancelled: () => boolean = () => false,
): Promise<Reading> {
  const note = (error: string | null, text = '', pages: number | null = null, noText = 0): void => {
    db.prepare(
      `INSERT OR REPLACE INTO document_text
         (document_id, text, characters, pages, no_text_layer, hash, error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(d.id, text, text.length, pages, noText, d.hash, error);
  };

  inTransaction(db, () => {
    db.prepare('DELETE FROM document_search WHERE rowid = ?').run(d.id);
    note(INTERRUPTED);
  });

  try {
    const { size } = await stat(join(root, d.path));
    if (size > maxReadableBytes()) {
      throw new Error(`too large to read its text (${Math.round(size / 1024 / 1024)} MB)`);
    }
    const r = await extractText(join(root, d.path), d.extension);
    if (cancelled()) return 'cancelled';
    inTransaction(db, () => {
      note(null, r?.text, r?.pages, !r || r.noTextLayer ? 1 : 0);
      if (r && !r.noTextLayer) {
        db.prepare('INSERT INTO document_search (rowid, text, document_id) VALUES (?, ?, ?)').run(
          d.id,
          r.text,
          d.id,
        );
      }
    });
    return !r || r.noTextLayer ? 'no-text' : 'read';
  } catch (e) {
    if (cancelled()) return 'cancelled';
    // An error of the system (the disk went away) or of the database says
    // nothing about the document: it stays pending.
    if (e instanceof Error && ('syscall' in e || 'errcode' in e)) {
      forget(db, d.id);
      return 'unavailable';
    }
    note(e instanceof Error ? e.message : String(e));
    return 'failed';
  }
}

/** The background reader. */
export class TextReader {
  readonly state = { reading: false, pending: 0, unreadable: 0 };

  /** Which run is the current one, so that a cancelled one notices it is not. */
  private generation = 0;
  private current: number | null = null;

  constructor(
    private readonly db: DB,
    private readonly log: (message: string) => void = () => {},
  ) {}

  /**
   * Reads everything pending. Called while already at it, it does nothing:
   * what has just arrived is picked up before finishing.
   */
  async run(root: string): Promise<void> {
    if (this.state.reading) return;
    const mine = ++this.generation;
    const cancelled = (): boolean => mine !== this.generation;
    // What could not be opened stays pending, but not in this run.
    const tried = new Set<number>();
    let read = 0;

    this.state.reading = true;
    try {
      for (;;) {
        const pending = pendingTexts(this.db).filter((d) => !tried.has(d.id));
        this.state.pending = pending.length;
        if (pending.length === 0) break;

        // In short stretches, so that what has just been copied does not
        // have to wait for everything that was already in line.
        for (const d of pending.slice(0, 50)) {
          tried.add(d.id);
          this.current = d.id;
          const outcome = await readText(this.db, root, d, cancelled);
          if (cancelled()) return;
          this.current = null;
          this.state.pending--;
          if (outcome === 'read') read++;
          if (outcome === 'failed') this.log(`could not read the text of ${d.path}`);
          await nextTurn();
          if (cancelled()) return;
        }
      }
      if (read > 0) this.log(`text of ${read} documents ready to be searched`);
    } finally {
      if (!cancelled()) {
        this.state.reading = false;
        this.state.pending = 0;
        this.state.unreadable = unreadableTexts(this.db);
      }
    }
  }

  /** Stops at once. Whatever was half read starts over the next time. */
  cancel(): void {
    this.generation++;
    if (this.current !== null) forget(this.db, this.current);
    this.current = null;
    this.state.reading = false;
    this.state.pending = 0;
  }
}
