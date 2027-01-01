/**
 * Watching the user's folders.
 *
 * Without this, indexing had to be launched by hand every time something was
 * copied to the archive folder. The watcher picks up additions, changes and
 * removals while the server is running, so a new document appears in the
 * application seconds after being dropped in the folder.
 *
 * It is still read-only: observing a directory does not modify it.
 *
 * File system notifications cannot be trusted on a network share — and a NAS
 * is typically used over SMB from other machines — so a full sweep is also
 * run periodically. Watching gives immediacy; the sweep gives the guarantee
 * that nothing is left out.
 */

import { watch, type FSWatcher } from 'chokidar';
import { join, relative } from 'node:path';
import type { DB } from '../server/db.js';
import { index, indexOne, markMissing, settleChanged } from './indexer.js';
import { pruneEmptyFolderUnits } from './folder-units.js';
import { TextReader } from './text-reader.js';
import { inSkippedFolder } from './filename-parser.js';

export interface WatcherOptions {
  /** The folder to watch. Null until the user chooses one: it then idles. */
  root: string | null;
  thumbnailDir: string;
  /** Minutes between full sweeps. 0 disables them. */
  sweepMinutes?: number;
  /** Also read the text inside the documents. */
  withText?: boolean;
  log?: (message: string) => void;
}

export interface WatcherState {
  active: boolean;
  pending: number;
  processed: number;
  lastChange: string | null;
  lastSweep: string | null;
  sweeping: boolean;
  /** The reading of the text inside the documents. */
  text: { reading: boolean; pending: number; unreadable: number };
}

/** Wait before processing a file: a long copy notifies several times. */
const SETTLE_MS = 2500;

export class Watcher {
  private watcher: FSWatcher | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  /** Notified files, each with its settle timer. */
  private queue = new Map<string, NodeJS.Timeout>();
  /** The ones that stopped moving, waiting for their turn. */
  private ready = new Set<string>();
  /** The ones with other contents under the same name, waiting for the rest. */
  private changed = new Set<string>();
  /** What is under way, so that stopping can wait for it. */
  private processing: Promise<void> | null = null;
  private sweepUnderWay: Promise<void> | null = null;
  private folderChange: Promise<unknown> = Promise.resolve();
  /** Goes up on stopping: a sweep from before then is abandoned. */
  private generation = 0;

  private readonly texts: TextReader;
  readonly state: WatcherState;

  constructor(
    private readonly db: DB,
    private readonly op: WatcherOptions,
  ) {
    this.texts = new TextReader(db, (m) => this.log(m));
    this.state = {
      active: false,
      pending: 0,
      processed: 0,
      lastChange: null,
      lastSweep: null,
      sweeping: false,
      text: this.texts.state,
    };
  }

  private log(message: string): void {
    this.op.log?.(message);
  }

  start(): void {
    const root = this.op.root;
    // No folder chosen yet: nothing to watch until changeRoot() gives one.
    if (this.watcher || !root) return;

    this.watcher = watch(root, {
      // Does not report what already exists at start-up: the sweep handles
      // that.
      ignoreInitial: true,
      // Wait until the file stops growing. Copying a 6 MB image to a NAS over
      // the network is not instantaneous, and processing it half-written
      // would give the wrong hash.
      awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 300 },
      // The same folders the indexer skips. Without #snapshot, chokidar walked
      // every Synology snapshot and exhausted the system's file watchers
      // (ENOSPC).
      ignored: (path) => inSkippedFolder(relative(root, path)),
      // On a network share system notifications do not always arrive; polling
      // is more expensive but reliable. Enabled only when needed.
      usePolling: process.env.REGESTA_POLLING === '1',
      interval: 30_000,
      // chokidar polls binary files (images, PDFs...) at its own, much shorter
      // interval, 300 ms by default. With thousands of files that is tens of
      // thousands of stat calls a second, which starves the thread pool the
      // indexer also reads and hashes files with.
      binaryInterval: 30_000,
    });

    this.watcher
      .on('add', (path) => this.enqueue(path))
      .on('change', (path) => this.enqueue(path))
      .on('unlink', (path) => {
        markMissing(this.db, root, path);
        this.state.lastChange = new Date().toISOString();
        this.log(`gone: ${path}`);
      })
      .on('error', (e) => {
        // With no watchers left, carrying on only fills the log with one line
        // per file. Watching stops and the periodic sweep takes over.
        if ((e as NodeJS.ErrnoException).code === 'ENOSPC') {
          if (!this.watcher) return;
          this.log(
            'the system allows no more file watchers (ENOSPC); watching stops and ' +
              'changes will be picked up by the periodic sweep',
          );
          void this.watcher.close();
          this.watcher = null;
          this.state.active = false;
          return;
        }
        this.log(`watch error: ${String(e)}`);
      });

    this.state.active = true;
    this.log(`watching ${root}`);

    const minutes = this.op.sweepMinutes ?? 360;
    if (minutes > 0) {
      this.sweepTimer = setInterval(() => void this.sweep(), minutes * 60_000);
      // This timer must not keep the process alive.
      this.sweepTimer.unref?.();
    }
  }

  /**
   * Notes a file down to be processed once it stops moving. If several
   * notifications arrive for the same file, only the last one counts.
   */
  private enqueue(path: string): void {
    clearTimeout(this.queue.get(path));
    this.queue.set(
      path,
      setTimeout(() => {
        this.queue.delete(path);
        this.ready.add(path);
        this.processing ??= this.processReady().finally(() => {
          this.processing = null;
        });
      }, SETTLE_MS),
    );
    this.countPending();
  }

  private countPending(): void {
    this.state.pending = this.queue.size + this.ready.size + this.changed.size;
  }

  /**
   * Processes the files one by one. A whole folder copied at once settles at
   * once, and making hundreds of thumbnails at the same time takes more memory
   * than a NAS has.
   */
  private async processReady(): Promise<void> {
    do {
      // What is added meanwhile is reached too.
      for (const path of this.ready) {
        this.ready.delete(path);
        await this.process(path);
      }
      // Files renamed together are told apart only together, so nothing is
      // settled while there is more to come. Its turn brings back here.
      if (this.queue.size === 0) await this.settle();
    } while (this.ready.size > 0);
    if (this.queue.size === 0) pruneEmptyFolderUnits(this.db);
  }

  /** Settles the files that changed under the same name. */
  private async settle(): Promise<void> {
    const root = this.op.root;
    if (!root || this.changed.size === 0) return;
    const mine = this.generation;
    const files = [...this.changed];
    this.changed.clear();
    await settleChanged(this.db, root, files, {
      thumbnailDir: this.op.thumbnailDir,
      cancelled: () => mine !== this.generation,
      onSettled: (path) => this.noteIndexed(path),
      onError: (path, e) => this.log(`could not index ${path}: ${String(e)}`),
    });
    this.countPending();
  }

  private noteIndexed(path: string): void {
    this.readTexts();
    this.state.processed++;
    this.state.lastChange = new Date().toISOString();
    this.log(`indexed: ${path}`);
  }

  private async process(path: string): Promise<void> {
    const root = this.op.root;
    if (!root) return;
    try {
      const id = await indexOne(this.db, root, path, this.op.thumbnailDir, (p) => this.changed.add(p));
      if (id !== null) this.noteIndexed(path);
    } catch (e) {
      this.log(`could not index ${path}: ${String(e)}`);
    } finally {
      this.countPending();
    }
  }

  /** Reads, in the background, the text of whatever has not been read yet. */
  private readTexts(): void {
    if (this.op.withText === false || !this.op.root) return;
    this.texts
      .run(this.op.root)
      .catch((e) => this.log(`reading the text of the documents failed: ${String(e)}`));
  }

  /**
   * Full sweep of the folder. It picks up whatever watching may have missed:
   * notifications that never arrive over the network, changes made while the
   * server was stopped, files moved between folders.
   */
  async sweep(): Promise<void> {
    if (this.sweepUnderWay) return;
    this.sweepUnderWay = this.sweepOnce().finally(() => {
      this.sweepUnderWay = null;
    });
    await this.sweepUnderWay;
  }

  private async sweepOnce(): Promise<void> {
    const root = this.op.root;
    if (!root) return;
    const mine = this.generation;
    const cancelled = (): boolean => mine !== this.generation;
    this.state.sweeping = true;
    this.log('full sweep');

    try {
      const r = await index(this.db, {
        root,
        thumbnailDir: this.op.thumbnailDir,
        cancelled,
      });
      if (cancelled()) return;
      this.state.lastSweep = new Date().toISOString();
      if (r.added || r.updated || r.missing) {
        // Otherwise the interface keeps saying "no changes" about files the
        // sweep itself has just picked up.
        this.state.lastChange = this.state.lastSweep;
        this.log(`sweep: ${r.added} added, ${r.updated} updated, ${r.missing} missing`);
      }
    } catch (e) {
      this.log(`the sweep failed: ${String(e)}`);
    } finally {
      this.state.sweeping = false;
    }
    if (!cancelled()) this.readTexts();
  }

  /**
   * Switches to watching another folder, without restarting the server.
   *
   * Used when the user changes the indexed folder from the interface: the
   * natural thing is for watching to follow the new folder straight away.
   */
  async changeRoot(next: string): Promise<void> {
    // One change at a time: between two, the sweep of the first would go on
    // filing under the second folder what it finds in the first.
    const change = this.folderChange.then(async () => {
      if (next === this.op.root) return;
      await this.stop();
      this.op.root = next;
      this.start();
      // Not awaited here, or changing again would have to wait for it. But it
      // has started: stopping abandons it.
      return { sweep: this.sweep() };
    });
    this.folderChange = change.catch(() => {});

    // The sweep is awaited before treating the change as done: fired without
    // waiting, it could overlap with the flagging of missing files and leave
    // the new folder's counts half finished.
    await (await change)?.sweep;
  }

  async stop(): Promise<void> {
    for (const t of this.queue.values()) clearTimeout(t);
    this.queue.clear();
    this.ready.clear();
    this.changed.clear();
    this.countPending();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.texts.cancel();
    this.generation++;
    await this.watcher?.close();
    this.watcher = null;
    this.state.active = false;
    // At most, what is left of one file each.
    await Promise.all([this.processing, this.sweepUnderWay]);
    this.texts.cancel();
  }
}

/** Absolute path of a document inside the indexed root. */
export function pathOf(root: string, relativePath: string): string {
  return join(root, relativePath);
}
