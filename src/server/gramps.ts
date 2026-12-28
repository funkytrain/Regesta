/**
 * Reader for the Gramps tree.
 *
 * The rule that governs this module: **it only reads, and never the original
 * file**. Regesta copies the Gramps `sqlite.db` into its own folder and
 * queries the copy, so Gramps can be open at the same time and it is
 * impossible for this application to corrupt the family tree.
 *
 * Gramps is the authority on people; Regesta is the authority on
 * documents. Data is pulled in here only to be shown beside the document:
 * identifiers, notes, the participants of an event and the citations already
 * recorded.
 *
 * Format: Gramps stores each object serialised in `json_data` (JSON in recent
 * versions, Python pickle in older ones) and repeats some fields in columns
 * of their own so they can be indexed. The columns are preferred where they
 * exist, and the blob is only consulted for what is not broken out.
 */

import { DatabaseSync } from 'node:sqlite';
import { renameSync } from 'node:fs';
import { copyFile, mkdir, open, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { nameSearch } from './name-search.js';

export interface GrampsPerson {
  handle: string;
  gramps_id: string;
  name: string;
  surname: string;
  gender: number | null;
  /** '1871-1952' or 'b. 1871': tells apart namesakes from different eras. */
  dates?: string | null;
}

export interface GrampsEvent {
  handle: string;
  gramps_id: string;
  type: string;
  date: string | null;
  place: string | null;
  description: string | null;
  participants: Array<{ gramps_id: string; name: string; role: string }>;
  notes: string[];
  citations: Array<{ source: string; page: string | null }>;
}

/**
 * Gramps event types, by their numeric code.
 *
 * Copied from `gramps/gen/lib/eventtype.py` in the Gramps source, which is
 * the only authority: the numbers follow no visible order, and guessing them
 * turned divorces into marriages. 0 is a type of the user's own, whose name
 * comes with the event.
 */
export const EVENT = {
  MARRIAGE: 1,
  MARRIAGE_SETTLEMENT: 2,
  MARRIAGE_LICENCE: 3,
  MARRIAGE_CONTRACT: 4,
  MARRIAGE_BANNS: 5,
  ENGAGEMENT: 6,
  DIVORCE: 7,
  DIVORCE_FILING: 8,
  ANNULMENT: 9,
  ALTERNATE_MARRIAGE: 10,
  ADOPTED: 11,
  BIRTH: 12,
  DEATH: 13,
  ADULT_CHRISTENING: 14,
  BAPTISM: 15,
  BAR_MITZVAH: 16,
  BAS_MITZVAH: 17,
  BLESSING: 18,
  BURIAL: 19,
  CAUSE_OF_DEATH: 20,
  CENSUS: 21,
  CHRISTENING: 22,
  CONFIRMATION: 23,
  CREMATION: 24,
  DEGREE: 25,
  EDUCATION: 26,
  ELECTED: 27,
  EMIGRATION: 28,
  FIRST_COMMUNION: 29,
  IMMIGRATION: 30,
  GRADUATION: 31,
  MEDICAL_INFORMATION: 32,
  MILITARY_SERVICE: 33,
  NATURALIZATION: 34,
  NOBILITY_TITLE: 35,
  NUMBER_OF_MARRIAGES: 36,
  OCCUPATION: 37,
  ORDINATION: 38,
  PROBATE: 39,
  PROPERTY: 40,
  RELIGION: 41,
  RESIDENCE: 42,
  RETIREMENT: 43,
  WILL: 44,
  STILLBIRTH: 45,
} as const;

const EVENT_TYPES: Record<number, string> = {
  '-1': 'Unknown',
  [EVENT.MARRIAGE]: 'Marriage',
  [EVENT.MARRIAGE_SETTLEMENT]: 'Marriage Settlement',
  [EVENT.MARRIAGE_LICENCE]: 'Marriage License',
  [EVENT.MARRIAGE_CONTRACT]: 'Marriage Contract',
  [EVENT.MARRIAGE_BANNS]: 'Marriage Banns',
  [EVENT.ENGAGEMENT]: 'Engagement',
  [EVENT.DIVORCE]: 'Divorce',
  [EVENT.DIVORCE_FILING]: 'Divorce Filing',
  [EVENT.ANNULMENT]: 'Annulment',
  [EVENT.ALTERNATE_MARRIAGE]: 'Alternate Marriage',
  [EVENT.ADOPTED]: 'Adopted',
  [EVENT.BIRTH]: 'Birth',
  [EVENT.DEATH]: 'Death',
  [EVENT.ADULT_CHRISTENING]: 'Adult Christening',
  [EVENT.BAPTISM]: 'Baptism',
  [EVENT.BAR_MITZVAH]: 'Bar Mitzvah',
  [EVENT.BAS_MITZVAH]: 'Bas Mitzvah',
  [EVENT.BLESSING]: 'Blessing',
  [EVENT.BURIAL]: 'Burial',
  [EVENT.CAUSE_OF_DEATH]: 'Cause Of Death',
  [EVENT.CENSUS]: 'Census',
  [EVENT.CHRISTENING]: 'Christening',
  [EVENT.CONFIRMATION]: 'Confirmation',
  [EVENT.CREMATION]: 'Cremation',
  [EVENT.DEGREE]: 'Degree',
  [EVENT.EDUCATION]: 'Education',
  [EVENT.ELECTED]: 'Elected',
  [EVENT.EMIGRATION]: 'Emigration',
  [EVENT.FIRST_COMMUNION]: 'First Communion',
  [EVENT.IMMIGRATION]: 'Immigration',
  [EVENT.GRADUATION]: 'Graduation',
  [EVENT.MEDICAL_INFORMATION]: 'Medical Information',
  [EVENT.MILITARY_SERVICE]: 'Military Service',
  [EVENT.NATURALIZATION]: 'Naturalization',
  [EVENT.NOBILITY_TITLE]: 'Nobility Title',
  [EVENT.NUMBER_OF_MARRIAGES]: 'Number of Marriages',
  [EVENT.OCCUPATION]: 'Occupation',
  [EVENT.ORDINATION]: 'Ordination',
  [EVENT.PROBATE]: 'Probate',
  [EVENT.PROPERTY]: 'Property',
  [EVENT.RELIGION]: 'Religion',
  [EVENT.RESIDENCE]: 'Residence',
  [EVENT.RETIREMENT]: 'Retirement',
  [EVENT.WILL]: 'Will',
  [EVENT.STILLBIRTH]: 'Stillbirth',
};

/**
 * Roles of a participant in an event, from `gramps/gen/lib/eventroletype.py`.
 * As above, 0 is one of the user's own.
 */
const ROLES: Record<number, string> = {
  '-1': 'Unknown',
  1: 'Primary', 2: 'Clergy', 3: 'Celebrant', 4: 'Aide',
  5: 'Bride', 6: 'Groom', 7: 'Witness', 8: 'Family',
  9: 'Informant', 10: 'Godparent', 11: 'Father', 12: 'Mother',
  13: 'Parent', 14: 'Child', 15: 'Multiple birth', 16: 'Friend',
  17: 'Neighbor', 18: 'Officiator',
};

interface SurnamePart {
  prefix?: string;
  surname?: string;
  connector?: string;
}

/**
 * All the surnames of a person, written as Gramps shows them.
 *
 * The `surname` column holds only the first of the list, so a second surname
 * entered apart would be neither shown nor found. Null when the blob cannot be
 * read, and then the column is all there is.
 */
function fullSurname(person: unknown): string | null {
  const list = (person as { primary_name?: { surname_list?: SurnamePart[] } } | null)?.primary_name
    ?.surname_list;
  if (!Array.isArray(list) || list.length === 0) return null;
  return list
    .map(({ prefix, surname, connector }) => {
      const own = [prefix, surname].filter(Boolean).join(' ');
      // A hyphen joins the two surnames with no space, as in Gramps.
      return connector === '-' ? `${own}-` : `${own} ${connector ?? ''} `;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A person as they are listed and searched. */
interface Named {
  handle: string;
  gramps_id: string;
  given: string;
  surname: string;
  /** The first surname alone, as the column has it. */
  first: string;
  gender: number | null;
}

/** Gender in Gramps: 0 female, 1 male, 2 unknown. */
export const GENDERS: Record<number, string> = { 0: 'Female', 1: 'Male', 2: 'Unknown' };

/**
 * Decodes the Gramps `json_data`.
 *
 * Recent versions store JSON; older ones store a Python pickle, which is not
 * interpreted. Returns null instead of throwing, because an unreadable blob
 * must not stop the column data from being displayed.
 */
function readBlob(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  try {
    const text =
      typeof value === 'string'
        ? value
        : new TextDecoder('utf-8', { fatal: false }).decode(value as Uint8Array);
    const trimmed = text.trim();
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

interface Links {
  /** Handles of the events of each person, by the handle of the person. */
  events: Map<string, Set<string>>;
  /** Who appears in each event and in what role, by the handle of the event. */
  participants: Map<string, GrampsEvent['participants']>;
  /** Names of the parents and of the spouses, by the handle of the person. */
  parents: Map<string, string[]>;
  spouses: Map<string, string[]>;
}

/** What tells one namesake from another. */
export interface GrampsPortrait {
  events: Array<{ type: string; date: string | null; place: string | null }>;
  parents: string[];
  spouses: string[];
}

/** The events that say who someone was, before any other. */
const VITAL_EVENTS = new Set(['Birth', 'Baptism', 'Christening', 'Marriage', 'Death', 'Burial']);

/** What was brought in is not a Gramps tree, or not a whole one. */
export class NotATreeError extends Error {}

/**
 * Whether a file starts like an SQLite database. Anything else is turned down
 * without copying it.
 */
async function looksLikeSqlite(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const start = Buffer.alloc(16);
    await file.read(start, 0, 16, 0);
    return start.toString('latin1') === 'SQLite format 3\0';
  } finally {
    await file.close();
  }
}

/**
 * Whether a file is a Gramps tree that can be read, with someone in it.
 *
 * `handle` tells it from other databases with a table of people, Regesta's
 * own among them. The check of the whole file is for a copy made while Gramps
 * was writing, or cut short by a full disk: it opens, and fails later.
 */
function isTree(path: string): boolean {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    if (!db.prepare('SELECT handle, gramps_id FROM person LIMIT 1').get()) return false;
    const check = db.prepare('PRAGMA quick_check(1)').get() as { quick_check: string } | undefined;
    return check?.quick_check === 'ok';
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export class GrampsReader {
  private db: DatabaseSync | null = null;
  /** Columns present in each table, so the reader adapts to the version. */
  private columnsByTable = new Map<string, Set<string>>();
  /**
   * Events already resolved. Walking the whole tree takes several seconds and
   * its content only changes when the copy is refreshed, so it is cached.
   */
  private eventCache: ReturnType<GrampsReader['computeEventsWithPerson']> | null = null;

  /** Who takes part in what. Cached for the same reason. */
  private links: Links | null = null;

  /** Everyone by name. Cached: the surnames are inside each person's blob. */
  private names: Named[] | null = null;

  /** The copy being brought in, if any: two at once would write the same file. */
  private refreshing: Promise<unknown> = Promise.resolve();

  constructor(private readonly copyPath: string) {}

  /**
   * Copies the Gramps sqlite.db and opens the copy.
   *
   * It is copied rather than opened in place because Gramps may have it open,
   * and because that way no failure of this application can reach it.
   *
   * The new copy is written apart and takes the place of the one in use only
   * once it is known to be a tree: if anything fails, that one stays.
   */
  refresh(sourcePath: string): Promise<{ copied_at: string; bytes: number }> {
    const turn = this.refreshing.then(() => this.bringIn(sourcePath));
    this.refreshing = turn.catch(() => {});
    return turn;
  }

  private async bringIn(sourcePath: string): Promise<{ copied_at: string; bytes: number }> {
    const info = await stat(sourcePath);
    // Neither a folder nor a device, which might never end.
    if (!info.isFile() || !(await looksLikeSqlite(sourcePath))) throw new NotATreeError(sourcePath);
    await mkdir(dirname(this.copyPath), { recursive: true });

    const incoming = `${this.copyPath}.new`;
    try {
      await copyFile(sourcePath, incoming);
      if (!isTree(incoming)) throw new NotATreeError(sourcePath);
      // Together, with nothing in between: a request reading the tree would
      // open the old copy again, and Windows does not replace an open file.
      this.close();
      renameSync(incoming, this.copyPath);
    } finally {
      for (const suffix of ['', '-wal', '-shm']) await rm(incoming + suffix, { force: true });
    }
    return { copied_at: new Date().toISOString(), bytes: info.size };
  }

  open(): boolean {
    if (this.db) return true;
    try {
      this.db = new DatabaseSync(this.copyPath, { readOnly: true });
      this.columnsByTable.clear();
      // The copy may be a different one: anything computed over the
      // previous copy no longer holds.
      this.eventCache = null;
      this.links = null;
      this.names = null;
      return true;
    } catch {
      this.db = null;
      return false;
    }
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      /* it was already closed */
    }
    this.db = null;
  }

  /** Columns of a table; empty set if the table does not exist. */
  private cols(table: string): Set<string> {
    if (this.columnsByTable.has(table)) return this.columnsByTable.get(table)!;
    let set = new Set<string>();
    try {
      const rows = this.db!.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      set = new Set(rows.map((f) => f.name));
    } catch {
      /* table absent in this version */
    }
    this.columnsByTable.set(table, set);
    return set;
  }

  private hasTable(table: string): boolean {
    return this.cols(table).size > 0;
  }

  /** Summary of the tree, to tell whether the copy is usable. */
  summary(): { people: number; families: number; events: number; citations: number } | null {
    if (!this.open()) return null;
    const count = (t: string): number => {
      if (!this.hasTable(t)) return 0;
      try {
        return (this.db!.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
      } catch {
        return 0;
      }
    };
    return {
      people: count('person'),
      families: count('family'),
      events: count('event'),
      citations: count('citation'),
    };
  }

  /**
   * Searches people by name. Used to link a document to the Gramps person it
   * refers to.
   */
  searchPeople(query: string, limit = 20): GrampsPerson[] {
    if (!this.open() || !this.hasTable('person')) return [];

    const cols = this.cols('person');
    // Gramps has stored the name in separate columns since 5.x; in earlier
    // versions it has to be pulled out of the blob.
    const hasNameColumns = cols.has('given_name') && cols.has('surname');

    try {
      if (hasNameColumns) {
        // Filtering happens in memory: the SQLite LIKE operator is only
        // case-insensitive over ASCII, these names carry accents, and not all
        // the surnames are in a column.
        const rankOf = nameSearch(query);
        const found = this.named().flatMap((p) => {
          const rank = rankOf(`${p.given} ${p.surname}`);
          return rank === null ? [] : [{ p, rank }];
        });
        // Those written as typed go first, so the limit does not leave them out.
        found.sort((a, b) => a.rank - b.rank);

        return found.slice(0, limit).map(({ p }) => ({
          handle: p.handle,
          gramps_id: p.gramps_id,
          name: p.given,
          surname: p.surname,
          gender: p.gender,
          // The years tell namesakes apart, which within one family are
          // the rule rather than the exception.
          dates: this.datesOf(p.handle),
        }));
      }

      // Blob walk: slower, but only needed on old trees.
      const rows = this.db!.prepare('SELECT handle, gramps_id, json_data FROM person LIMIT 5000')
        .all() as Array<{ handle: string; gramps_id: string; json_data: unknown }>;

      const needle = query.toLowerCase();
      const out: GrampsPerson[] = [];
      for (const f of rows) {
        const o = readBlob(f.json_data) as { primary_name?: { first_name?: string } } | null;
        const givenName = o?.primary_name?.first_name ?? '';
        if (givenName.toLowerCase().includes(needle)) {
          out.push({ handle: f.handle, gramps_id: f.gramps_id, name: givenName, surname: '', gender: null });
          if (out.length >= limit) break;
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  /** Everyone in the tree, ordered by surname. Needs the name columns. */
  private named(): Named[] {
    if (this.names) return this.names;
    const cols = this.cols('person');
    const rows = this.db!.prepare(
      `SELECT handle, gramps_id, given_name, surname${cols.has('gender') ? ', gender' : ''}${
        cols.has('json_data') ? ', json_data' : ''
      } FROM person ORDER BY surname, given_name`,
    ).all() as Array<{
      handle: string;
      gramps_id: string;
      given_name: string | null;
      surname: string | null;
      gender?: number;
      json_data?: unknown;
    }>;
    return (this.names = rows.map((r) => ({
      handle: r.handle,
      gramps_id: r.gramps_id,
      given: r.given_name ?? '',
      surname: fullSurname(readBlob(r.json_data)) ?? r.surname ?? '',
      first: r.surname ?? '',
      gender: r.gender ?? null,
    })));
  }

  /**
   * Birth and death years of a person, in short form.
   *
   * This is what tells namesakes apart: within one family the same names
   * recur for generations, and without the years there is no way to know
   * which one a document refers to.
   */
  private datesOf(handle: string): string | null {
    if (!this.hasTable('event')) return null;

    try {
      const p = this.db!.prepare('SELECT json_data FROM person WHERE handle = ?').get(handle) as
        | { json_data: unknown }
        | undefined;
      const o = readBlob(p?.json_data) as
        | {
            event_ref_list?: Array<{ ref?: string }>;
            birth_ref_index?: number;
            death_ref_index?: number;
          }
        | null;

      const refs = o?.event_ref_list ?? [];
      // Gramps stores the position of birth and death within the event
      // list, so there is no need to walk all of them.
      const yearOf = (idx: number | undefined): string | null => {
        if (idx === undefined || idx < 0 || !refs[idx]?.ref) return null;
        const e = this.db!.prepare('SELECT json_data FROM event WHERE handle = ?').get(
          refs[idx]!.ref,
        ) as { json_data: unknown } | undefined;
        const fecha = dateText((readBlob(e?.json_data) as { date?: unknown } | null)?.date);
        return fecha ? fecha.slice(0, 4) : null;
      };

      const born = yearOf(o?.birth_ref_index);
      const died = yearOf(o?.death_ref_index);

      if (born && died) return `${born}–${died}`;
      if (born) return `b. ${born}`;
      if (died) return `†${died}`;
      return null;
    } catch {
      return null;
    }
  }

  /** A person by their Gramps identifier (I0042). */
  person(grampsId: string): GrampsPerson | null {
    if (!this.open() || !this.hasTable('person')) return null;
    const cols = this.cols('person');

    try {
      const f = this.db!.prepare(
        `SELECT handle, gramps_id${cols.has('given_name') ? ', given_name, surname' : ''}${
          cols.has('gender') ? ', gender' : ''
        }${cols.has('json_data') ? ', json_data' : ''} FROM person WHERE gramps_id = ?`,
      ).get(grampsId) as
        | {
            handle: string; gramps_id: string; given_name?: string; surname?: string;
            gender?: number; json_data?: unknown;
          }
        | undefined;
      if (!f) return null;

      return {
        handle: f.handle,
        gramps_id: f.gramps_id,
        name: f.given_name ?? '',
        surname: fullSurname(readBlob(f.json_data)) ?? f.surname ?? '',
        gender: f.gender ?? null,
        dates: this.datesOf(f.handle),
      };
    } catch {
      return null;
    }
  }

  /**
   * Everyone in the tree by name, including those with nothing dated: they
   * appear in no event, yet they are namesakes like any other. `short` is the
   * name with the first surname alone, for those who have more.
   */
  people(): Array<{ gramps_id: string; name: string; short?: string }> {
    if (!this.open() || !this.cols('person').has('given_name')) return [];
    try {
      return this.named().map((p) => {
        const name = [p.given, p.surname].filter(Boolean).join(' ');
        const short = [p.given, p.first].filter(Boolean).join(' ');
        return { gramps_id: p.gramps_id, name, ...(short === name ? {} : { short }) };
      });
    } catch {
      return [];
    }
  }

  /**
   * Each family, by the Gramps ids of its parents and children: who is whose
   * relative, to tell a tie the tree knows from one it does not.
   */
  families(): Array<{ parents: string[]; children: string[] }> {
    if (!this.open() || !this.hasTable('family') || !this.hasTable('person')) return [];
    try {
      const ids = new Map(
        (this.db!.prepare('SELECT handle, gramps_id FROM person').all() as Array<{
          handle: string; gramps_id: string;
        }>).map((p) => [p.handle, p.gramps_id]),
      );
      const known = (handles: Array<string | null | undefined>): string[] =>
        handles.flatMap((h) => (h && ids.has(h) ? [ids.get(h)!] : []));
      return (this.db!.prepare('SELECT json_data FROM family').all() as Array<{ json_data: unknown }>).map((f) => {
        const o = readBlob(f.json_data) as {
          father_handle?: string | null;
          mother_handle?: string | null;
          child_ref_list?: Array<{ ref?: string }>;
        } | null;
        return {
          parents: known([o?.father_handle, o?.mother_handle]),
          children: known((o?.child_ref_list ?? []).map((c) => c?.ref)),
        };
      });
    } catch {
      return [];
    }
  }

  /**
   * The places of the tree, with the other names each is known by. They are
   * what the names of folders and files are compared with, to link a
   * document to the place it is about.
   */
  places(): Array<{ gramps_id: string; name: string; also: string[] }> {
    if (!this.open() || !this.hasTable('place')) return [];
    try {
      const rows = this.db!.prepare('SELECT gramps_id, json_data FROM place').all() as Array<{
        gramps_id: string;
        json_data: unknown;
      }>;
      return rows.flatMap((r) => {
        const o = readBlob(r.json_data) as {
          title?: string;
          name?: { value?: string };
          alt_names?: Array<{ value?: string }>;
        } | null;
        const name = o?.name?.value || o?.title;
        if (!name) return [];
        const also = (o?.alt_names ?? []).map((a) => a.value ?? '').filter((a) => a && a !== name);
        return [{ gramps_id: r.gramps_id, name, also }];
      });
    } catch {
      return [];
    }
  }

  /**
   * Events of a person, with their participants, notes and citations.
   *
   * This is what is shown beside the document: if this record is a given
   * person's baptism, see what Gramps says about that baptism and who else
   * appears in it. The undated ones go last.
   */
  eventsOfPerson(handle: string): GrampsEvent[] {
    if (!this.open() || !this.hasTable('event')) return [];

    const events = [...(this.linksOf().events.get(handle) ?? [])]
      .slice(0, 60)
      .map((h) => this.event(h))
      .filter((e): e is GrampsEvent => e !== null);
    const order = (e: GrampsEvent): string => (/^\d{4}/.test(e.date ?? '') ? e.date! : '9999');
    return events.sort((x, y) => (order(x) < order(y) ? -1 : order(x) > order(y) ? 1 : 0));
  }

  /**
   * A person in short: when and where they lived, and whose child and spouse
   * they were. It is what is shown to choose between namesakes.
   */
  portrait(grampsId: string): GrampsPortrait | null {
    const p = this.person(grampsId);
    if (!p) return null;

    const all = this.eventsOfPerson(p.handle);
    const vital = all.filter((e) => VITAL_EVENTS.has(e.type));
    // With little vital data, a residence or an occupation still places them.
    const others = vital.length < 2 ? all.filter((e) => !VITAL_EVENTS.has(e.type)).slice(0, 3) : [];
    const links = this.linksOf();

    return {
      events: [...vital, ...others].map(({ type, date, place }) => ({ type, date, place })),
      parents: links.parents.get(p.handle) ?? [],
      spouses: links.spouses.get(p.handle) ?? [],
    };
  }

  private linksOf(): Links {
    this.links ??= this.computeLinks();
    return this.links;
  }

  /**
   * Who takes part in what, in both directions. The tree has no table for it:
   * each person lists their own events, and each family those of the couple --
   * marriages above all, which no person mentions.
   */
  private computeLinks(): Links {
    const links: Links = {
      events: new Map(), participants: new Map(), parents: new Map(), spouses: new Map(),
    };
    const names = new Map<string, { gramps_id: string; name: string }>();

    const add = (person: string, event: string, role: string): void => {
      const who = names.get(person);
      if (!who) return;
      const theirs = links.events.get(person) ?? new Set();
      links.events.set(person, theirs);
      if (theirs.has(event)) return;
      theirs.add(event);
      const people = links.participants.get(event) ?? [];
      links.participants.set(event, people);
      people.push({ ...who, role });
    };

    try {
      type Refs = { event_ref_list?: Array<{ ref?: string; role?: unknown }> } | null;

      const rows = this.db!.prepare(
        `SELECT handle, gramps_id, json_data${this.cols('person').has('given_name') ? ', given_name, surname' : ''}
         FROM person`,
      ).all() as Array<{
        handle: string; gramps_id: string; json_data: unknown; given_name?: string; surname?: string;
      }>;
      for (const f of rows) {
        const o = readBlob(f.json_data);
        names.set(f.handle, {
          gramps_id: f.gramps_id,
          name: [f.given_name, fullSurname(o) ?? f.surname].filter(Boolean).join(' ') || f.gramps_id,
        });
        for (const r of (o as Refs)?.event_ref_list ?? []) {
          if (r?.ref) add(f.handle, r.ref, roleName(r.role));
        }
      }

      if (!this.hasTable('family')) return links;
      for (const f of this.db!.prepare('SELECT json_data FROM family').all() as Array<{ json_data: unknown }>) {
        const o = readBlob(f.json_data) as
          | (Refs & {
              father_handle?: string | null;
              mother_handle?: string | null;
              child_ref_list?: Array<{ ref?: string }>;
            })
          | null;
        const couple = [o?.father_handle, o?.mother_handle].map((h) => (h ? names.get(h) : undefined));
        for (const child of o?.child_ref_list ?? []) {
          if (!child?.ref) continue;
          const theirs = couple.flatMap((c) => (c ? [c.name] : []));
          links.parents.set(child.ref, [...(links.parents.get(child.ref) ?? []), ...theirs]);
        }
        [o?.father_handle, o?.mother_handle].forEach((spouse, i) => {
          const other = couple[1 - i];
          if (spouse && other) links.spouses.set(spouse, [...(links.spouses.get(spouse) ?? []), other.name]);
        });
        for (const r of o?.event_ref_list ?? []) {
          for (const spouse of [o?.father_handle, o?.mother_handle]) {
            if (r?.ref && spouse) add(spouse, r.ref, 'Spouse');
          }
        }
      }
    } catch {
      /* whatever could be read is used */
    }
    return links;
  }

  /** An event with all its context. */
  event(handle: string): GrampsEvent | null {
    if (!this.open() || !this.hasTable('event')) return null;

    try {
      const cols = this.cols('event');
      const f = this.db!.prepare(
        `SELECT handle, gramps_id, json_data${cols.has('place') ? ', place' : ''} FROM event WHERE handle = ?`,
      ).get(handle) as
        | { handle: string; gramps_id: string; json_data: unknown; place?: string }
        | undefined;
      if (!f) return null;

      const o = readBlob(f.json_data) as Record<string, unknown> | null;

      return {
        handle: f.handle,
        gramps_id: f.gramps_id,
        type: typeName(o?.type),
        date: dateText(o?.date),
        // The `place` column is more direct than digging through the blob.
        place: this.placeName((f.place ?? o?.place) as string | undefined),
        description: (o?.description as string) || null,
        participants: (this.linksOf().participants.get(handle) ?? []).slice(0, 25),
        notes: this.notesOf(o?.note_list as string[] | undefined),
        citations: this.citationsOf(o?.citation_list as string[] | undefined),
      };
    } catch {
      return null;
    }
  }

  private placeName(handle: string | undefined): string | null {
    if (!handle || !this.hasTable('place')) return null;
    try {
      const cols = this.cols('place');
      if (cols.has('title')) {
        const f = this.db!.prepare('SELECT title FROM place WHERE handle = ?').get(handle) as
          | { title: string }
          | undefined;
        if (f?.title) return f.title;
      }
      const f = this.db!.prepare('SELECT json_data FROM place WHERE handle = ?').get(handle) as
        | { json_data: unknown }
        | undefined;
      const o = readBlob(f?.json_data) as { title?: string; name?: { value?: string } } | null;
      return o?.title || o?.name?.value || null;
    } catch {
      return null;
    }
  }

  private notesOf(handles: string[] | undefined): string[] {
    if (!handles?.length || !this.hasTable('note')) return [];
    const out: string[] = [];
    for (const h of handles.slice(0, 8)) {
      try {
        const f = this.db!.prepare('SELECT json_data FROM note WHERE handle = ?').get(h) as
          | { json_data: unknown }
          | undefined;
        const o = readBlob(f?.json_data) as { text?: { string?: string } | string } | null;
        const text = typeof o?.text === 'string' ? o.text : o?.text?.string;
        if (text) out.push(text.slice(0, 1200));
      } catch {
        /* unreadable note: skipped */
      }
    }
    return out;
  }

  private citationsOf(handles: string[] | undefined): Array<{ source: string; page: string | null }> {
    if (!handles?.length || !this.hasTable('citation')) return [];
    const out: Array<{ source: string; page: string | null }> = [];

    for (const h of handles.slice(0, 10)) {
      try {
        const c = this.db!.prepare('SELECT json_data FROM citation WHERE handle = ?').get(h) as
          | { json_data: unknown }
          | undefined;
        const o = readBlob(c?.json_data) as { page?: string; source_handle?: string } | null;

        let source = '(untitled source)';
        if (o?.source_handle && this.hasTable('source')) {
          const cols = this.cols('source');
          if (cols.has('title')) {
            const s = this.db!.prepare('SELECT title FROM source WHERE handle = ?').get(
              o.source_handle,
            ) as { title: string } | undefined;
            if (s?.title) source = s.title;
          }
        }
        out.push({ source, page: o?.page || null });
      } catch {
        /* unreadable citation: skipped */
      }
    }
    return out;
  }

  /**
   * Every event in the tree, with the person it belongs to.
   *
   * This is the basis of the gaps panel: crossing it with the linked
   * documents reveals which facts in the tree have no record backing them up,
   * which is precisely what is left to look for in the archives.
   *
   * The relation runs from person to event, not the other way round, so the
   * people are walked and their references resolved.
   */
  eventsWithPerson(): ReturnType<GrampsReader['computeEventsWithPerson']> {
    this.eventCache ??= this.computeEventsWithPerson();
    return this.eventCache;
  }

  private computeEventsWithPerson(): Array<{
    event_id: string;
    type: string;
    type_code: number;
    date: string | null;
    year: number | null;
    place: string | null;
    /** The place's Gramps ID, to know it is the tree's own. */
    place_id: string | null;
    person_id: string;
    person: string;
    citations: number;
  }> {
    if (!this.open() || !this.hasTable('event') || !this.hasTable('person')) return [];

    try {
      // Events are loaded into memory in one go: twelve thousand rows are
      // few, and querying them one by one would be far slower.
      const events = new Map<
        string,
        {
          gramps_id: string; type: string; code: number; date: string | null;
          place: string | null; place_id: string | null; citations: number;
        }
      >();

      const placeIds = new Map<string, string>();
      if (this.hasTable('place')) {
        for (const p of this.db!.prepare('SELECT handle, gramps_id FROM place').all() as Array<{
          handle: string;
          gramps_id: string;
        }>) placeIds.set(p.handle, p.gramps_id);
      }

      const eventCols = this.cols('event');
      for (const f of this.db!.prepare(
        `SELECT handle, gramps_id, json_data${eventCols.has('place') ? ', place' : ''} FROM event`,
      ).all() as Array<{ handle: string; gramps_id: string; json_data: unknown; place?: string }>) {
        const o = readBlob(f.json_data) as Record<string, unknown> | null;
        const rawType = o?.type as { value?: number } | undefined;

        events.set(f.handle, {
          gramps_id: f.gramps_id,
          type: typeName(o?.type),
          code: rawType?.value ?? -1,
          date: dateText(o?.date),
          place: this.placeName((f.place ?? o?.place) as string | undefined),
          place_id: placeIds.get((f.place ?? o?.place) as string) ?? null,
          citations: (o?.citation_list as string[] | undefined)?.length ?? 0,
        });
      }

      const personCols = this.cols('person');
      const out: Array<{
        event_id: string;
        type: string;
        type_code: number;
        date: string | null;
        year: number | null;
        place: string | null;
        place_id: string | null;
        person_id: string;
        person: string;
        citations: number;
      }> = [];

      // Keyed by handle so the spouses of each family can be resolved
      // later; Gramps references them by handle and not by gramps_id.
      const people = new Map<string, { gramps_id: string; name: string }>();

      for (const f of this.db!.prepare(
        `SELECT handle, gramps_id, json_data${personCols.has('given_name') ? ', given_name, surname' : ''} FROM person`,
      ).all() as Array<{
        handle: string;
        gramps_id: string;
        json_data: unknown;
        given_name?: string;
        surname?: string;
      }>) {
        const o = readBlob(f.json_data) as { event_ref_list?: Array<{ ref?: string }> } | null;
        const fullName =
          [f.given_name, fullSurname(o) ?? f.surname].filter(Boolean).join(' ') || f.gramps_id;
        people.set(f.handle, { gramps_id: f.gramps_id, name: fullName });

        for (const ref of o?.event_ref_list ?? []) {
          const e = ref?.ref ? events.get(ref.ref) : undefined;
          if (!e) continue;

          out.push({
            event_id: e.gramps_id,
            type: e.type,
            type_code: e.code,
            date: e.date,
            year: e.date ? Number(e.date.slice(0, 4)) || null : null,
            place: e.place,
            place_id: e.place_id,
            person_id: f.gramps_id,
            person: fullName,
            citations: e.citations,
          });
        }
      }

      // Marriages hang off the family, not the person: without this pass not
      // a single one would show up, because nothing references them from
      // `person`. Each event is attributed to both spouses.
      if (this.hasTable('family')) {
        for (const f of this.db!.prepare('SELECT json_data FROM family').all() as Array<{
          json_data: unknown;
        }>) {
          const o = readBlob(f.json_data) as {
            event_ref_list?: Array<{ ref?: string }>;
            father_handle?: string | null;
            mother_handle?: string | null;
          } | null;
          if (!o?.event_ref_list?.length) continue;

          const spouses = [o.father_handle, o.mother_handle]
            .map((h) => (h ? people.get(h) : undefined))
            .filter((p): p is { gramps_id: string; name: string } => p !== undefined);
          if (spouses.length === 0) continue;

          for (const ref of o.event_ref_list) {
            const e = ref?.ref ? events.get(ref.ref) : undefined;
            if (!e) continue;

            for (const c of spouses) {
              out.push({
                event_id: e.gramps_id,
                type: e.type,
                type_code: e.code,
                date: e.date,
                year: e.date ? Number(e.date.slice(0, 4)) || null : null,
                place: e.place,
                place_id: e.place_id,
                person_id: c.gramps_id,
                person: c.name,
                citations: e.citations,
              });
            }
          }
        }
      }

      return out;
    } catch {
      return [];
    }
  }
}

/* ---------- Formatting helpers ---------- */

function typeName(tipo: unknown): string {
  if (Array.isArray(tipo)) {
    const [code, text] = tipo as [number, string];
    return EVENT_TYPES[code] || text || 'Event';
  }
  if (typeof tipo === 'object' && tipo !== null) {
    const o = tipo as { value?: number; string?: string };
    return EVENT_TYPES[o.value ?? -1] || o.string || 'Event';
  }
  return 'Event';
}

function roleName(role: unknown): string {
  if (Array.isArray(role)) {
    const [code, text] = role as [number, string];
    return ROLES[code] || text || 'Participant';
  }
  if (typeof role === 'object' && role !== null) {
    const o = role as { value?: number; string?: string };
    return ROLES[o.value ?? -1] || o.string || 'Participant';
  }
  return 'Participant';
}

/**
 * Gramps date to text.
 *
 * Its structure stores day, month and year separately, with a zero where the
 * value is not recorded: in old registers it is common to know only the year.
 */
function dateText(fecha: unknown): string | null {
  if (!fecha) return null;

  // Gramps structure: { dateval: [day, month, year, modifier], text: '...' }.
  // A zero means 'not recorded', which is frequent in old registers: many
  // entries give only the year.
  const o = fecha as { dateval?: unknown; text?: string };
  const val = Array.isArray(fecha) ? (fecha as unknown[])[3] : o.dateval;

  if (Array.isArray(val) && val.length >= 3) {
    const day = Number(val[0]) || 0;
    const month = Number(val[1]) || 0;
    const year = Number(val[2]) || 0;

    if (!year) return o.text?.trim() || null;

    const parts = [String(year).padStart(4, '0')];
    if (month) {
      parts.push(String(month).padStart(2, '0'));
      if (day) parts.push(String(day).padStart(2, '0'));
    }
    return parts.join('-');
  }

  return o.text?.trim() || null;
}
