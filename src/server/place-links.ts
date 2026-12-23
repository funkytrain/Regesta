/**
 * Linking documents to places, from the names of their folders and files,
 * and from the acts of the Gramps tree they record.
 *
 * A folder called after a town holds documents about that town, and a file
 * name may say where its record was written. Both are compared with the
 * places already known: those of the Gramps tree and those written in this
 * catalogue. Nothing is guessed from a word that is not a known place, and
 * every proposal says how sure it is:
 *
 * - certain: the folder is the place, or a word such as «parish of» comes
 *   right before it, or the file cites it after the year, or the tree has
 *   the act the file names (who, what and when) and says where it was;
 * - probable: the place is named among other words;
 * - doubtful: it may be a surname, the town of an archive, a province that
 *   carries the name of its capital, namesakes in the tree lived in
 *   different places, or more than one place is named.
 *
 * A folder is decided as a whole: «VALVERDE» with two thousand
 * documents is one decision, not two thousand.
 */

import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';
import { inTransaction } from './db.js';
import type { GrampsReader } from './gramps.js';
import { EVENTS_BY_RECORD_TYPE, MatchIndex, type Certainty } from './matching.js';
import { indexDocument } from './search-index.js';
import { ensurePlace } from './places.js';
import { parseName, type ParsedName } from '../indexer/filename-parser.js';
import { profile, profileEpoch } from '../indexer/profile.js';

export type Level = 'certain' | 'probable' | 'doubtful';

/** Why a place is proposed, and so how sure it is. */
export type Reason =
  | 'folder_is_place'
  | 'folder_mentions'
  | 'name_is_place'
  | 'marker'
  | 'cited'
  | 'agree'
  | 'mentioned'
  | 'topic'
  | 'new_place'
  | 'surname'
  | 'archive'
  | 'region'
  | 'several'
  | 'event'
  | 'confirmed'
  | 'namesakes';

/** Where a proposal comes from. */
export type Via = 'folder' | 'file' | 'event';

export interface Known {
  name: string;
  gramps_id: string | null;
}

export interface Proposal {
  document: number;
  place: Known;
  level: Level;
  reason: Reason;
  /** The folder it is decided with, as a whole; null if decided alone. */
  folder: string | null;
  via: Via;
}

const RANK: Record<Level, number> = { certain: 3, probable: 2, doubtful: 1 };

/** The words of a text, without case, accents or punctuation. */
export function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

const sameWords = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((w, i) => w === b[i]);

/** Whether `inner` appears, word for word, inside `outer`. */
function contains(outer: string[], inner: string[]): boolean {
  for (let i = 0; i + inner.length <= outer.length; i++) {
    if (inner.every((w, j) => outer[i + j] === w)) return true;
  }
  return false;
}

/** The places that are known, by their words. */
export class Gazetteer {
  /** Every place with a given name: more than one, and the name is ambiguous. */
  private byKey = new Map<string, Known[]>();
  /** Names by their first word, to look for them without trying every one. */
  private byFirst = new Map<string, string[][]>();
  /** The tree's places, by their Gramps ID. */
  private byTree = new Map<string, Known>();

  /** A place of the tree, as it is known here. */
  tree(grampsId: string): Known | null {
    return this.byTree.get(grampsId) ?? null;
  }

  add(name: string, place: Known): void {
    if (place.gramps_id && !this.byTree.has(place.gramps_id)) this.byTree.set(place.gramps_id, place);
    const w = words(name);
    if (w.join('').length < 3) return;
    const key = w.join(' ');
    const list = this.byKey.get(key);
    if (!list) {
      this.byKey.set(key, [place]);
      this.byFirst.set(w[0]!, [...(this.byFirst.get(w[0]!) ?? []), w]);
      return;
    }
    // The same place known twice, here and in the tree: the tree's is kept.
    const twin = list.find(
      (p) => !p.gramps_id || !place.gramps_id || p.gramps_id === place.gramps_id,
    );
    if (twin) {
      if (!twin.gramps_id && place.gramps_id) Object.assign(twin, place);
    } else {
      list.push(place);
    }
  }

  get size(): number {
    return this.byKey.size;
  }

  /** The places named in some words: the longest name wins where two overlap. */
  find(ws: string[]): Array<{ at: number; end: number; places: Known[] }> {
    const out: Array<{ at: number; end: number; places: Known[] }> = [];
    for (let i = 0; i < ws.length; i++) {
      const names = (this.byFirst.get(ws[i]!) ?? [])
        .filter((n) => sameWords(ws.slice(i, i + n.length), n))
        .sort((a, b) => b.length - a.length);
      const name = names[0];
      if (!name) continue;
      out.push({ at: i, end: i + name.length, places: this.byKey.get(name.join(' '))! });
      i += name.length - 1;
    }
    return out;
  }
}

/** The places of the Gramps tree and of this catalogue. */
export function buildGazetteer(db: DB, gramps: GrampsReader | null | undefined): Gazetteer {
  const g = new Gazetteer();
  for (const p of gramps?.places() ?? []) {
    for (const name of [p.name, ...p.also]) g.add(name, { name: p.name, gramps_id: p.gramps_id });
  }
  const own = db.prepare('SELECT id, name, gramps_id FROM place').all() as Array<{
    id: number;
    name: string;
    gramps_id: string | null;
  }>;
  const byId = new Map(own.map((p) => [p.id, p]));
  for (const p of own) g.add(p.name, { name: p.name, gramps_id: p.gramps_id });
  for (const v of db.prepare('SELECT place_id, spelling FROM place_variant').all() as Array<{
    place_id: number;
    spelling: string;
  }>) {
    const p = byId.get(v.place_id);
    if (p) g.add(v.spelling, { name: p.name, gramps_id: p.gramps_id });
  }
  const written = db
    .prepare("SELECT DISTINCT place FROM description WHERE place IS NOT NULL AND place <> ''")
    .all() as Array<{ place: string }>;
  for (const { place } of written) g.add(place, { name: place, gramps_id: null });
  return g;
}

/** The words of the profile that tell how a place is named. */
function vocabulary() {
  const p = profile();
  const list = (xs: string[] | undefined) => (xs ?? []).map(words).filter((w) => w.length);
  return {
    markers: list(p.placeMarkers),
    archive: new Set(list(p.archiveWords).flat()),
    region: list(p.regionWords),
  };
}

type Vocabulary = ReturnType<typeof vocabulary>;

const endsWith = (ws: string[], tail: string[]): boolean =>
  tail.length <= ws.length && sameWords(ws.slice(ws.length - tail.length), tail);

/** How a place found among some words is named, and so how surely. */
function judge(
  ws: string[],
  hit: { at: number; end: number; places: Known[] },
  v: Vocabulary,
): { level: Level; reason: Reason } | null {
  const before = ws.slice(0, hit.at);
  if (hit.places.length > 1) return { level: 'doubtful', reason: 'several' };
  // 'ARCHIVO MUNICIPAL AYUNTAMIENTO DE X': where the archive is, whatever
  // word comes right before the place. In English the archive comes after
  // it: 'X RECORD OFFICE'.
  const after = ws.slice(hit.end, hit.end + 3);
  if ([...before.slice(-4), ...after].some((w) => v.archive.has(w))) return { level: 'doubtful', reason: 'archive' };
  if (v.region.some((r) => contains(ws, r))) return { level: 'doubtful', reason: 'region' };
  if (v.markers.some((m) => endsWith(before, m))) return { level: 'certain', reason: 'marker' };
  return null;
}

const IMAGE = /\.(jpe?g|png|tiff?|gif|bmp|webp|heic)$/i;

/** What the file name says of the place, one proposal for each place named. */
function fromFileName(
  fileName: string,
  parsed: ParsedName,
  g: Gazetteer,
  v: Vocabulary,
): Array<Omit<Proposal, 'document' | 'folder' | 'via'>> {
  const stem = fileName.replace(/\.[^.]+$/, '');
  const ws = words(stem);
  const people = words([parsed.name, parsed.secondName].filter(Boolean).join(' '));
  const cited = parsed.place ? words(parsed.place) : [];
  // A title of a book or an article, not the name of a person; and one
  // written as a sentence, where 'en' is just a word.
  const sentence = /\p{Ll}/u.test(stem);
  const title = parsed.recordType === 'unknown' && (!IMAGE.test(fileName) || sentence);
  const out: Array<Omit<Proposal, 'document' | 'folder' | 'via'>> = [];

  for (const hit of g.find(ws)) {
    const place = hit.places[0]!;
    const named = ws.slice(hit.at, hit.end);
    const said = judge(ws, hit, v);
    // In a title, 'en' is part of a sentence, not where a record was written:
    // 'mercaderes del puerto en Valverde'.
    if (said?.reason === 'marker' && title && sentence) out.push({ place, level: 'probable', reason: 'topic' });
    else if (said) out.push({ place, ...said });
    else if (hit.at === 0 && hit.end === ws.length) out.push({ place, level: 'certain', reason: 'name_is_place' });
    else if (contains(cited, named)) out.push({ place, level: 'certain', reason: 'cited' });
    // 'BAUTISMO JUAN SORIA BAS': a surname, as often as a town.
    else if (contains(people, named) && !title) out.push({ place, level: 'doubtful', reason: 'surname' });
    else if (title) out.push({ place, level: 'probable', reason: 'topic' });
    else out.push({ place, level: 'probable', reason: 'mentioned' });
  }

  // A place the file cites that is not known yet: offered, never taken alone.
  if (parsed.place && !g.find(cited).length) {
    out.push({ place: { name: parsed.place, gramps_id: null }, level: 'probable', reason: 'new_place' });
  }
  return out;
}

/** What the folders say of the place: the surest of them, the deepest on a tie. */
function fromFolders(
  folders: string[],
  g: Gazetteer,
  v: Vocabulary,
): (Omit<Proposal, 'document' | 'via'> & { folder: string }) | null {
  let best: (Omit<Proposal, 'document' | 'via'> & { folder: string }) | null = null;
  for (let i = folders.length - 1; i >= 0; i--) {
    const ws = words(folders[i]!);
    const hits = g.find(ws);
    // 'VALVERDE Y ROBLEDO REVISTA' is about two places, not one.
    const several = new Set(hits.map((h) => key(h.places[0]!))).size > 1;
    for (const hit of hits) {
      const place = hit.places[0]!;
      const said = (several ? { level: 'doubtful' as const, reason: 'several' as const } : null) ??
        judge(ws, hit, v) ??
        (hit.at === 0 && hit.end === ws.length
          ? { level: 'certain' as const, reason: 'folder_is_place' as const }
          : { level: 'probable' as const, reason: 'folder_mentions' as const });
      if (!best || RANK[said.level] > RANK[best.level]) {
        best = { place, ...said, folder: folders.slice(0, i + 1).join('/') };
      }
    }
  }
  return best;
}

const key = (p: Known) => words(p.name).join(' ');

/** The tree's events, indexed by who took part and when. */
export interface TreeEvents {
  index: MatchIndex;
  /** Each event's kind, and the Gramps ID of its place. */
  events: Map<string, { code: number; place: string | null }>;
}

/** Built once for each copy of the tree: indexing it takes about a second. */
const eventsByCopy = new WeakMap<object, TreeEvents & { epoch: number }>();

export function treeEvents(gramps: GrampsReader | null | undefined): TreeEvents | null {
  if (!gramps?.open() || typeof gramps.eventsWithPerson !== 'function') return null;
  const all = gramps.eventsWithPerson();
  if (all.length === 0) return null;
  let t = eventsByCopy.get(all);
  // Built with the match keys of a profile: with another, it is built again.
  if (!t || t.epoch !== profileEpoch()) {
    t = {
      epoch: profileEpoch(),
      index: new MatchIndex(gramps),
      events: new Map(all.map((e) => [e.event_id, { code: e.type_code, place: e.place_id ?? null }])),
    };
    eventsByCopy.set(all, t);
  }
  return t;
}

const LEVEL_OF: Record<Certainty, Level> = { certain: 'certain', probable: 'probable', uncertain: 'doubtful' };

/**
 * Where the tree says the act the file names took place: the same people,
 * the same kind of act, the same year. As sure as the match of the people.
 */
function fromEvents(parsed: ParsedName, t: TreeEvents | null, g: Gazetteer): Omit<Proposal, 'document' | 'folder' | 'via'> | null {
  const kinds = EVENTS_BY_RECORD_TYPE[parsed.recordType];
  if (!t || !parsed.name || !parsed.year || !kinds) return null;
  const { first, second, event } = t.index.forCouple(parsed.name, parsed.secondName, parsed.year, parsed.recordType);
  // A death in the year of a baptism says nothing of where the baptism was.
  const placeOf = (c: { event: string }) => {
    const e = t.events.get(c.event);
    return e?.place && kinds.includes(e.code) ? g.tree(e.place) : null;
  };
  // Both spouses in the same wedding: that one, whatever else there is.
  const shared = event ? [...first, ...second].find((c) => c.event === event) : undefined;
  if (shared) {
    const place = placeOf(shared);
    return place ? { place, level: LEVEL_OF[shared.certainty], reason: 'event' } : null;
  }
  const candidates = first.length ? first : second;
  const places = candidates.map(placeOf);
  const place = places[0];
  if (!place || places.some((p) => !p)) return null;
  if (candidates.length === 1) {
    return { place, level: LEVEL_OF[candidates[0]!.certainty], reason: 'event' };
  }
  // Namesakes: which one it is cannot be told, but where may still be.
  return new Set(places.map((p) => key(p!))).size === 1
    ? { place, level: 'probable', reason: 'event' }
    : { place, level: 'doubtful', reason: 'namesakes' };
}

type Candidate = Omit<Proposal, 'document'>;

/** The place proposed for one document, if any. */
export function propose(
  document: { id: number; path: string },
  g: Gazetteer,
  v: Vocabulary = vocabulary(),
  t: TreeEvents | null = null,
): Proposal | null {
  const parts = document.path.split(/[\\/]/);
  const fileName = parts.pop()!;
  const parsed = parseName(fileName);
  const folder = fromFolders(parts, g, v);
  const event = fromEvents(parsed, t, g);
  const all: Candidate[] = [
    ...(folder ? [{ ...folder, via: 'folder' as const }] : []),
    ...fromFileName(fileName, parsed, g, v).map((f) => ({ ...f, folder: null, via: 'file' as const })),
    // Decided with the other documents of its folder that the tree puts in
    // the same place.
    ...(event ? [{ ...event, folder: parts.join('/'), via: 'event' as const }] : []),
  ];
  if (all.length === 0) return null;

  const usable = all.filter((c) => c.level !== 'doubtful');
  const places = new Set(usable.map((c) => key(c.place)));
  const surest = (cs: Candidate[]) =>
    cs.reduce((b, c) => (RANK[c.level] > RANK[b.level] ? c : b));

  if (usable.length === 0) return { document: document.id, ...surest(all) };
  // The file names another place than its folder, or the tree another than
  // both: decided on its own, so that it does not hold back the rest.
  if (places.size > 1) {
    return { document: document.id, ...surest(usable), level: 'doubtful', reason: 'several', folder: null, via: 'file' };
  }
  // Two of them agree: that is as sure as it gets. The folder's is kept, so
  // the document is decided with the rest of its folder.
  const vias = new Set(usable.map((c) => c.via));
  if (vias.size > 1) {
    const kept = usable.find((c) => c.via === 'folder') ?? usable.find((c) => c.via === 'event')!;
    return { document: document.id, ...kept, level: 'certain', reason: vias.has('event') ? 'confirmed' : 'agree' };
  }
  return { document: document.id, ...surest(usable) };
}

/** Documents that have no place yet, nor a decision about one. */
function undecided(db: DB): Array<{ id: number; path: string; name: string }> {
  return db
    .prepare(
      `SELECT d.id, d.path, d.name FROM document d
       LEFT JOIN description des ON des.document_id = d.id
       LEFT JOIN place_link pl ON pl.document_id = d.id
       WHERE d.present = 1 AND COALESCE(des.place, '') = '' AND pl.document_id IS NULL
       ORDER BY d.path`,
    )
    .all() as Array<{ id: number; path: string; name: string }>;
}

export interface FolderGroup {
  folder: string;
  place: string;
  /** From the folder's name, or from what the tree says of each document. */
  via: Via;
  gramps_id: string | null;
  level: Level;
  reason: Reason;
  documents: number[];
  sample: string[];
}

/**
 * What one decision about a folder stands for. What the tree says is
 * grouped by how sure it is, so that the surest are not held back by a few
 * namesakes.
 */
function groupKey(folder: string, place: string, via: Via | undefined, level: Level | undefined): string {
  return [folder, words(place).join(' '), via === 'event' ? `event ${level}` : ''].join('\u0000');
}

/** Every proposal, folders gathered into one decision each. */
export function proposals(db: DB, g: Gazetteer, t: TreeEvents | null = null) {
  const v = vocabulary();
  const groups = new Map<string, FolderGroup>();
  const documents: Array<Proposal & { name: string; path: string }> = [];

  for (const d of undecided(db)) {
    const p = propose(d, g, v, t);
    if (!p) continue;
    if (p.folder === null) {
      documents.push({ ...p, name: d.name, path: d.path });
      continue;
    }
    const k = groupKey(p.folder, p.place.name, p.via, p.level);
    let group = groups.get(k);
    if (!group) {
      group = {
        folder: p.folder, place: p.place.name, via: p.via, gramps_id: p.place.gramps_id,
        level: p.level, reason: p.reason, documents: [], sample: [],
      };
      groups.set(k, group);
    }
    // A group is as sure as its least sure document.
    if (RANK[p.level] < RANK[group.level]) Object.assign(group, { level: p.level, reason: p.reason });
    group.documents.push(p.document);
    if (group.sample.length < 3) group.sample.push(d.name);
  }

  const order = <T extends { level: Level }>(xs: T[], size: (x: T) => number) =>
    xs.sort((a, b) => RANK[b.level] - RANK[a.level] || size(b) - size(a));
  return {
    folders: order([...groups.values()], (f) => f.documents.length),
    documents: order(documents, () => 0),
  };
}

/**
 * Writes the place into the description of each document that still has
 * none, and notes the decision. The place is added to the catalogue's list,
 * linked to the tree when it comes from it.
 */
function accept(db: DB, items: Array<{ document: number; place: Known }>, batch: string): number {
  let written = 0;
  const known = new Set<string>();
  for (const { document, place } of items) {
    if (!known.has(place.name)) {
      known.add(place.name);
      const id = ensurePlace(db, place.name);
      if (place.gramps_id) {
        db.prepare('UPDATE place SET gramps_id = ? WHERE id = ? AND gramps_id IS NULL').run(place.gramps_id, id);
      }
    }
    db.prepare('INSERT OR IGNORE INTO description (document_id) VALUES (?)').run(document);
    const r = db
      .prepare(
        `UPDATE description SET place = ?, updated_at = datetime('now')
         WHERE document_id = ? AND COALESCE(place, '') = ''`,
      )
      .run(place.name, document);
    if (Number(r.changes) === 0) continue;
    indexDocument(db, document);
    note(db, document, place.name, 'accepted', batch);
    written++;
  }
  return written;
}

function note(db: DB, document: number, place: string, status: string, batch: string): void {
  db.prepare(
    `INSERT OR REPLACE INTO place_link (document_id, place, status, batch, decided_at)
     VALUES (?, ?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'))`,
  ).run(document, place, status, batch);
}

interface Choice {
  /** Whole folders, each with the place it was offered, as it was offered. */
  folders?: Array<{ folder: string; place: string; via?: Via; level?: Level }>;
  /** Single documents, with the place offered for each. */
  documents?: number[];
  /** Everything offered at this level. */
  level?: Level;
}

export function registerPlaceLinks(
  app: FastifyInstance,
  db: DB,
  gramps: GrampsReader | null | undefined,
): void {
  const gazetteer = () => buildGazetteer(db, gramps);
  const offered = (g: Gazetteer) => proposals(db, g, treeEvents(gramps));

  /** What can be linked, and how surely. */
  app.get('/api/place-links', async () => {
    const g = gazetteer();
    const { folders, documents } = offered(g);
    return {
      known: g.size,
      folders,
      documents: documents.map((d) => ({
        id: d.document, name: d.name, path: d.path, place: d.place.name,
        gramps_id: d.place.gramps_id, level: d.level, reason: d.reason,
      })),
    };
  });

  /** The documents a choice stands for, worked out again from what is there now. */
  const chosen = (choice: Choice): Array<{ document: number; place: Known }> => {
    const { folders, documents } = offered(gazetteer());
    const out: Array<{ document: number; place: Known }> = [];
    const wantFolder = new Set(
      (choice.folders ?? [])
        .filter((f) => typeof f.place === 'string') // without its place it is none of those offered
        .map((f) => groupKey(f.folder, f.place, f.via, f.level)),
    );
    for (const f of folders) {
      if (choice.level === f.level || wantFolder.has(groupKey(f.folder, f.place, f.via, f.level))) {
        for (const d of f.documents) out.push({ document: d, place: { name: f.place, gramps_id: f.gramps_id } });
      }
    }
    const wantDoc = new Set((choice.documents ?? []).map(Number));
    for (const d of documents) {
      if (choice.level === d.level || wantDoc.has(d.document)) out.push({ document: d.document, place: d.place });
    }
    return out;
  };

  const newBatch = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  app.post<{ Body: Choice }>('/api/place-links/accept', async (request, reply) => {
    const items = chosen(request.body ?? {});
    if (items.length === 0) return reply.code(400).send({ error: 'Nothing to link' });
    const batch = newBatch();
    let accepted = 0;
    inTransaction(db, () => {
      accepted = accept(db, items, batch);
    });
    return { batch, accepted };
  });

  app.post<{ Body: Choice }>('/api/place-links/dismiss', async (request, reply) => {
    const items = chosen(request.body ?? {});
    if (items.length === 0) return reply.code(400).send({ error: 'Nothing to link' });
    const batch = newBatch();
    inTransaction(db, () => {
      for (const i of items) note(db, i.document, i.place.name, 'rejected', batch);
    });
    return { batch, dismissed: items.length };
  });

  /**
   * Undoes one decision taken in one go: the places written are taken out
   * again, unless they were changed since, and what was turned down is
   * offered again.
   */
  app.post<{ Body: { batch?: string } }>('/api/place-links/undo', async (request, reply) => {
    const batch = request.body?.batch;
    if (!batch) return reply.code(400).send({ error: 'Missing batch' });
    const rows = db
      .prepare('SELECT document_id, place, status FROM place_link WHERE batch = ?')
      .all(batch) as Array<{ document_id: number; place: string; status: string }>;
    inTransaction(db, () => {
      for (const r of rows) {
        if (r.status === 'accepted') {
          const c = db
            .prepare(
              `UPDATE description SET place = NULL, updated_at = datetime('now')
               WHERE document_id = ? AND place = ?`,
            )
            .run(r.document_id, r.place);
          if (Number(c.changes)) indexDocument(db, r.document_id);
        }
      }
      db.prepare('DELETE FROM place_link WHERE batch = ?').run(batch);
    });
    return { undone: rows.length };
  });
}
