/**
 * Automatic backups of the catalogue.
 *
 * Copying the database file by hand while the server runs can miss the latest
 * work: in WAL mode it sits in a second file until a checkpoint. `VACUUM INTO`
 * writes a complete, consistent copy instead, in a single file.
 *
 * One copy a day, next to the database, keeping the most recent ones. They
 * guard against mistakes and corruption, not against losing the disk: for
 * that, the data folder has to be copied elsewhere.
 *
 * Apart from those, one is made before a new version changes the database.
 */

import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

/** Only files named like this are ever counted or deleted as daily copies. */
const COPY_NAME = /^regesta-\d{4}-\d{2}-\d{2}\.db$/;

/** The ones made before an update, which the daily ones never push out. */
const UPDATE_NAME = /^regesta-before-update-\d{4}-\d{2}-\d{2}-\d{6}\.db$/;

/** How many of those are kept. */
const UPDATE_COPIES = 3;

const CHECK_EVERY_MS = 60 * 60_000;

/** In its own thread: over a large catalogue it would freeze the server. */
const COPY = `
  const { DatabaseSync } = require('node:sqlite');
  const { workerData } = require('node:worker_threads');
  const db = new DatabaseSync(workerData.from);
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('VACUUM INTO ?').run(workerData.to);
  db.close();`;

export interface BackupStatus {
  dir: string;
  /** How many copies are kept. 0: the automatic ones are off. */
  keep: number;
  copies: number;
  /** When the latest one was made, or null if there is none yet. */
  last: string | null;
  /** Why the last attempt failed, or null if it did not. */
  error: string | null;
}

/** One copy on disk. */
export interface BackupFile {
  name: string;
  bytes: number;
  modified: string;
  /** Made before a new version changed the database, not one of the daily ones. */
  before_update: boolean;
}

/** The most copies that can be asked to be kept: it is a guard, not a recommendation. */
export const MOST_COPIES = 90;

/** A number of copies typed or sent by someone: whole, from 0 to MOST_COPIES, or null. */
export function validCopies(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(n) && n >= 0 && n <= MOST_COPIES ? n : null;
}

export interface BackupOptions {
  /** The database to copy. */
  from: string;
  dir: string;
  keep: number;
  log?: (message: string) => void;
}

/** How many copies to keep, from REGESTA_BACKUPS. 0 turns them off. */
export function copiesToKeep(value: string | undefined): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isInteger(n) && n >= 0 ? n : 7;
}

/** The date on the user's clock, which is not the one in UTC near midnight. */
function day(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * Copies a database that a new version is about to change, into `backups`
 * beside it, and returns the name of the copy.
 *
 * It throws if the copy cannot be made, and the caller must then leave the
 * database alone: the previous version still opens it. It blocks, because
 * nothing may touch the database until it is over, and it is made even with
 * the daily copies off, as these are few and far between.
 */
export function copyBeforeUpdate(db: DatabaseSync, path: string, now = new Date()): string {
  const dir = join(dirname(path), 'backups');
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join('');
  const name = `regesta-before-update-${day(now)}-${time}.db`;
  // The process id, as a terminal command may be opening it at the same time.
  const partial = join(dir, `${name}.${process.pid}.partial`);

  try {
    mkdirSync(dir, { recursive: true });
    db.prepare('VACUUM INTO ?').run(partial);
    const file = openSync(partial, 'r+');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(partial, join(dir, name));
  } catch (e) {
    try {
      rmSync(partial, { force: true });
    } catch {
      /* what matters is why the copy failed */
    }
    throw new Error(
      'This version has to change the database, and the copy it makes first could not be written in ' +
        `${dir}. Nothing has been changed. Check the free space and the permissions of that folder: ` +
        (e instanceof Error ? e.message : String(e)),
      { cause: e },
    );
  }

  try {
    const copies = readdirSync(dir).filter((n) => UPDATE_NAME.test(n)).sort();
    for (const old of copies.slice(0, -UPDATE_COPIES)) rmSync(join(dir, old), { force: true });
  } catch {
    /* one too many is no reason not to start */
  }
  return name;
}

export class Backups {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private started = false;
  private error: string | null = null;
  private keep: number;

  constructor(private readonly op: BackupOptions) {
    this.keep = op.keep;
  }

  /** Makes today's copy if it is missing, and checks again every hour. */
  start(): void {
    this.started = true;
    if (this.keep === 0 || this.timer) return;
    void this.runIfDue();
    this.timer = setInterval(() => void this.runIfDue(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    this.started = false;
    this.halt();
  }

  private halt(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Changes how many are kept, while running. Turning them on makes today's
   * copy at once; lowering the number deletes nothing until the next copy is
   * made, which is when the old ones go.
   */
  setKeep(keep: number): void {
    const was = this.keep;
    this.keep = keep;
    if (keep === 0) this.halt();
    else if (this.started && was === 0) this.start();
  }

  /** The copies of one kind made so far, the daily ones by default, oldest first. */
  private async copies(kind = COPY_NAME): Promise<string[]> {
    try {
      return (await readdir(this.op.dir)).filter((n) => kind.test(n)).sort();
    } catch {
      return []; // the folder does not exist yet
    }
  }

  /** All the copies, with when each was made, the latest first. */
  async list(): Promise<BackupFile[]> {
    const found: BackupFile[] = [];
    for (const kind of [COPY_NAME, UPDATE_NAME]) {
      for (const name of await this.copies(kind)) {
        try {
          const info = await stat(join(this.op.dir, name));
          found.push({
            name,
            bytes: info.size,
            modified: info.mtime.toISOString(),
            before_update: kind === UPDATE_NAME,
          });
        } catch {
          /* removed in the meantime */
        }
      }
    }
    return found.sort((a, b) => b.modified.localeCompare(a.modified) || b.name.localeCompare(a.name));
  }

  /** Makes today's copy if there is none and they are on. */
  async runIfDue(now = new Date()): Promise<boolean> {
    if (this.keep === 0) return false;
    const name = `regesta-${day(now)}.db`;
    if ((await this.copies()).includes(name)) return false;
    return this.make(name);
  }

  /**
   * Makes a copy now, in place of today's if there already is one: it is for
   * saving what was just done before something risky. It works with the
   * automatic ones off, and then keeps just that one.
   */
  async runNow(now = new Date()): Promise<boolean> {
    return this.make(`regesta-${day(now)}.db`);
  }

  /**
   * Never throws: a failed backup is reported, and retried within the hour,
   * but it must not bring the server down. Returns whether a copy was made.
   */
  private async make(name: string): Promise<boolean> {
    if (this.running) return false;
    this.running = true;

    // Under another name until it is complete: an interrupted copy must not
    // pass for a good one.
    const partial = join(this.op.dir, `${name}.partial`);
    try {
      await mkdir(this.op.dir, { recursive: true });
      await rm(partial, { force: true });
      await this.copy(partial);
      const file = await open(partial, 'r+');
      try {
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(partial, join(this.op.dir, name));

      // Old ones go only once the new one is safe.
      for (const old of (await this.copies()).slice(0, -Math.max(this.keep, 1))) {
        await rm(join(this.op.dir, old), { force: true });
      }
      this.error = null;
      this.op.log?.(`saved ${name}`);
      return true;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.op.log?.(`failed: ${this.error}`);
      await rm(partial, { force: true }).catch(() => {});
      return false;
    } finally {
      this.running = false;
    }
  }

  private copy(to: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(COPY, { eval: true, workerData: { from: this.op.from, to } });
      worker.on('error', reject);
      worker.on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`the copy stopped with code ${code}`)),
      );
    });
  }

  async status(): Promise<BackupStatus> {
    const copies = await this.copies();
    const latest = copies.at(-1);
    let last: string | null = null;
    if (latest) {
      try {
        last = (await stat(join(this.op.dir, latest))).mtime.toISOString();
      } catch {
        /* removed in the meantime */
      }
    }
    return {
      dir: this.op.dir,
      keep: this.keep,
      copies: copies.length,
      last,
      error: this.error,
    };
  }
}
