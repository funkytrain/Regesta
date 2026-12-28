/**
 * How the documents, the people and the places hold together.
 *
 * Two documents are connected when somebody is in both. Part of that is
 * confirmed, because it was linked by hand; the rest is deduced, from the
 * names of the files and from what the documents say. The two are never
 * mixed: every connection says which it is, and why.
 *
 * It always starts from something -- a person, a document, a place -- and
 * shows what is around it. The whole archive at once would be a tangle.
 */

import type { FastifyInstance } from 'fastify';
import type { ApiContext } from './api.js';
import type { DB } from './db.js';
import { isNonRecordType, isPlausibleYear, placeSql, typeSql, yearSql } from './effective.js';
import type { GrampsReader } from './gramps.js';
import type { Candidate, Certainty, Why } from './matching.js';
import { NameFinder, whoIsNamed, type Context, type Hit } from './mentions.js';
import { PERSON_DOCUMENTS } from './people.js';
import { placeKey } from './places.js';

/**
 * A document naming more people than this is a compilation -- a pedigree, a
 * census, a study -- and being together in it proves nothing. It is shown,
 * but connects nobody.
 */
export const CROWD = 12;

/**
 * What somebody wrote later about the family, notes of one's own included.
 * It puts people together because its author did, so it is no coincidence.
 */
const STUDIES: ReadonlySet<string | null> = new Set(['research', 'book', 'article']);

/** How many are drawn around the centre, and beyond them. */
const FIRST_RING = 14;
const SECOND_RING = 16;
const PLACES = 4;

interface Room {
  first: number;
  second: number;
  places: number;
}
const SUMMED_UP: Room = { first: FIRST_RING, second: SECOND_RING, places: PLACES };
/** Everything, for who asks to see it all and will drag about to do so. */
const WHOLE: Room = { first: Infinity, second: Infinity, places: Infinity };
const FINDINGS = 40;

/** What was proposed from the name of each file, as the People screen does. */
export interface NamedMatch {
  document: number;
  role: string;
  people: Array<{ candidates: Candidate[] }>;
}

/** The tree as it is being matched: another object when the tree changes. */
export type TreeMatches = () => { tree: object; pending: () => NamedMatch[] } | null;

interface Tie {
  linked: boolean;
  certainty: Certainty;
  /** Null for what was linked by hand: nothing has to be explained. */
  why: Why | null;
  /** Where the text names them, if it does. */
  excerpt: string | null;
  /** What the People screen would link them as. Null when it cannot be told. */
  role: string | null;
}

interface Doc {
  id: number;
  title: string;
  type: string | null;
  year: number | null;
  place: string | null;
  thumbnail: string | null;
  abstract: string | null;
  /** By person: the Gramps id, or '#' and the id here for who is not in it. */
  people: Map<string, Tie>;
  crowded: boolean;
}

interface Graph {
  docs: Map<number, Doc>;
  /** The one that stands for each document, copies included. */
  docOf: Map<number, Doc>;
  names: Map<string, string>;
  byPerson: Map<string, Doc[]>;
  /** How many documents are of each place, by its key. */
  byPlace: Map<string, number>;
}

/** What is known of the tree, worked out once for each copy of it. */
class Tree {
  readonly finder: NameFinder;
  readonly names = new Map<string, string>();
  private spans = new Map<string, { first: number; last: number }>();
  private ties = new Map<string, Map<string, Kin>>();
  /** Places where the tree dates something of each person, by key. */
  readonly places = new Map<string, Set<string>>();

  constructor(gramps: GrampsReader) {
    const people = gramps.people?.() ?? [];
    this.finder = new NameFinder(people);
    for (const p of people) this.names.set(p.gramps_id, p.name);

    for (const e of gramps.eventsWithPerson()) {
      if (e.year) {
        const s = this.spans.get(e.person_id);
        this.spans.set(e.person_id, {
          first: Math.min(s?.first ?? e.year, e.year),
          last: Math.max(s?.last ?? e.year, e.year),
        });
      }
      if (e.place) {
        const theirs = this.places.get(e.person_id) ?? new Set();
        this.places.set(e.person_id, theirs.add(placeKey(e.place)));
      }
    }

    for (const f of gramps.families?.() ?? []) {
      const [a, b] = f.parents;
      if (a && b) this.tie(a, b, 'spouse', 'spouse');
      for (const child of f.children) for (const parent of f.parents) this.tie(child, parent, 'parent', 'child');
      for (const x of f.children) for (const y of f.children) if (x < y) this.tie(x, y, 'sibling', 'sibling');
    }
  }

  private tie(a: string, b: string, bIs: Kin, aIs: Kin): void {
    for (const [from, to, is] of [[a, b, bIs], [b, a, aIs]] as const) {
      const theirs = this.ties.get(from) ?? new Map<string, Kin>();
      this.ties.set(from, theirs);
      if (!theirs.has(to)) theirs.set(to, is);
    }
  }

  span = (id: string): { first: number; last: number } | null => this.spans.get(id) ?? null;
  relatives = (id: string): ReadonlySet<string> => new Set(this.ties.get(id)?.keys() ?? []);
  name = (id: string): string => this.names.get(id) ?? id;

  /** What `b` is to `a`: 'close' covers grandparents, uncles and in-laws. */
  kin(a: string, b: string): Kin | 'close' | null {
    const theirs = this.ties.get(a);
    if (!theirs) return null;
    const direct = theirs.get(b);
    if (direct) return direct;
    for (const between of theirs.keys()) if (this.ties.get(between)?.has(b)) return 'close';
    return null;
  }

  /** Whether the tree has something of theirs there, however it is written. */
  wasIn(person: string, place: string): boolean {
    const key = ` ${plain(place)} `;
    return [...(this.places.get(person) ?? [])].some((p) => {
      const known = ` ${plain(p)} `;
      return known.includes(key) || key.includes(known);
    });
  }
}

type Kin = 'parent' | 'child' | 'spouse' | 'sibling';

const plain = (place: string): string => placeKey(place).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** What was found in the text of each document, for as long as neither changes. */
class Texts {
  private tree: object | null = null;
  private found = new Map<string, { stamp: string; hits: Hit[] }>();

  constructor(private readonly db: DB) {}

  /** Forgets it all when the names looked for are others. */
  startWith(tree: object): void {
    if (this.tree === tree) return;
    this.tree = tree;
    this.found.clear();
  }

  private get(key: string, stamp: string, text: () => string, finder: NameFinder): { hits: Hit[]; read: boolean } {
    const before = this.found.get(key);
    if (before?.stamp === stamp) return { hits: before.hits, read: false };
    const hits = finder.find(text());
    this.found.set(key, { stamp, hits });
    return { hits, read: true };
  }

  /** What the file holds, then what was written about it here. */
  async read(finder: NameFinder): Promise<Map<number, Hit[][]>> {
    const { db } = this;
    const out = new Map<number, Hit[][]>();
    const add = (id: number, hits: Hit[]): void => {
      if (hits.length) out.set(id, [...(out.get(id) ?? []), hits]);
    };

    const written = db
      .prepare(
        `SELECT d.id, CONCAT_WS(' · ', de.people, de.abstract, de.transcription, de.notes,
                (SELECT GROUP_CONCAT(CONCAT_WS(' · ', e.abstract, e.transcription, e.notes), ' · ')
                   FROM entry e WHERE e.document_id = d.id)) AS text
         FROM document d LEFT JOIN description de ON de.document_id = d.id
         WHERE d.present = 1`,
      )
      .all() as Array<{ id: number; text: string }>;
    for (const w of written) if (w.text) add(w.id, this.get(`w${w.id}`, w.text, () => w.text, finder).hits);

    const texts = db
      .prepare(
        `SELECT t.document_id AS id, t.hash || ' ' || t.extracted_at || ' ' || t.characters AS stamp
         FROM document_text t JOIN document d ON d.id = t.document_id AND d.present = 1
         WHERE t.no_text_layer = 0 AND t.error IS NULL`,
      )
      .all() as Array<{ id: number; stamp: string }>;
    const one = db.prepare('SELECT text FROM document_text WHERE document_id = ?');
    for (const t of texts) {
      const { hits, read } = this.get(
        `t${t.id}`, t.stamp, () => (one.get(t.id) as { text: string } | undefined)?.text ?? '', finder,
      );
      add(t.id, hits);
      // A large archive takes seconds the first time: others are let through.
      if (read) await new Promise((r) => setImmediate(r));
    }
    return out;
  }
}

export function registerConnections(app: FastifyInstance, ctx: ApiContext, matches: TreeMatches): void {
  const { db } = ctx;
  const texts = new Texts(db);
  let known: { of: object; tree: Tree } | null = null;
  let building: Promise<unknown> = Promise.resolve();

  async function build(): Promise<{ graph: Graph; tree: Tree } | null> {
    const m = matches();
    if (!m || !ctx.gramps) return null;
    if (known?.of !== m.tree) known = { of: m.tree, tree: new Tree(ctx.gramps) };
    const { tree } = known;
    texts.startWith(m.tree);
    const named = await texts.read(tree.finder);
    return { tree, graph: buildGraph(db, tree, named, m.pending()) };
  }

  /** One at a time: two would read every text twice. */
  const connections = (): ReturnType<typeof build> => {
    const turn = building.then(build);
    building = turn.catch(() => {});
    return turn;
  };

  /** Where to start looking: what does not follow from what is known. */
  app.get('/api/map/findings', async (_request, reply) => {
    const c = await connections();
    if (!c) return reply.code(503).send({ error: 'No tree is connected' });
    return findings(c.graph, c.tree);
  });

  /** What ties two people together, through the documents. */
  app.get<{ Querystring: { from?: string; to?: string } }>('/api/map/path', async (request, reply) => {
    const c = await connections();
    if (!c) return reply.code(503).send({ error: 'No tree is connected' });
    const { from = '', to = '' } = request.query;
    return routes(c.graph, c.tree, from, to) ?? reply.code(404).send({ error: 'Two different people are needed' });
  });

  /** What is around a person, a document or a place. */
  app.get<{ Querystring: { person?: string; document?: string; place?: string; all?: string } }>(
    '/api/map/around',
    async (request, reply) => {
      const c = await connections();
      if (!c) return reply.code(503).send({ error: 'No tree is connected' });
      const { person, document, place, all } = request.query;
      const room = all === '1' ? WHOLE : SUMMED_UP;
      const map = person
        ? aroundPerson(c.graph, c.tree, person, room)
        : document
          ? aroundDocument(c.graph, c.tree, Number(document), room)
          : place
            ? aroundPlace(c.graph, place, room)
            : null;
      return map ?? reply.code(404).send({ error: 'Nothing to put at the centre' });
    },
  );
}

/* ---------- From one person to another ---------- */

/** Ways shown between two people: the shortest, and others through other documents. */
const ROUTES = 3;

interface Step {
  from: string;
  to: string;
  doc: Doc;
}

/**
 * The shortest chain of documents from one person to another: somebody in
 * both the first and the second, and so on. Doubtful names lengthen it, so
 * that a sure way is taken before a doubtful one of the same steps.
 */
function shortest(g: Graph, from: string, to: string, avoid: ReadonlySet<Doc>): Step[] | null {
  const cost = (t: Tie): number => (t.linked || t.certainty !== 'uncertain' ? 1 : 1.4);
  const far = new Map<string, number>([[from, 0]]);
  const came = new Map<string, Step>();
  const done = new Set<string>();
  for (;;) {
    let here: string | null = null;
    for (const [id, d] of far) if (!done.has(id) && (here === null || d < far.get(here)!)) here = id;
    if (here === null) return null;
    if (here === to) break;
    done.add(here);
    for (const doc of g.byPerson.get(here) ?? []) {
      if (doc.crowded || avoid.has(doc)) continue;
      for (const [next, tie] of doc.people) {
        const d = far.get(here)! + cost(doc.people.get(here)!) + cost(tie);
        if (done.has(next) || d >= (far.get(next) ?? Infinity)) continue;
        far.set(next, d);
        came.set(next, { from: here, to: next, doc });
      }
    }
  }
  const steps: Step[] = [];
  for (let at = to; at !== from; at = steps[0]!.from) steps.unshift(came.get(at)!);
  return steps;
}

function routes(g: Graph, tree: Tree, from: string, to: string) {
  const name = (id: string): string | undefined => g.names.get(id) ?? tree.names.get(id);
  if (from === to || !name(from) || !name(to)) return null;
  const person = (id: string) => ({ id, name: name(id)! });

  const found: Step[][] = [];
  const used = new Set<Doc>();
  while (found.length < ROUTES) {
    const steps = shortest(g, from, to, used);
    if (!steps) break;
    found.push(steps);
    for (const s of steps) used.add(s.doc);
  }
  return {
    from: person(from),
    to: person(to),
    kin: tree.kin(from, to),
    routes: found.map((steps) =>
      steps.map((s) => ({
        from: person(s.from),
        to: person(s.to),
        document: brief(s.doc),
        ties: [s.doc.people.get(s.from)!, s.doc.people.get(s.to)!],
      })),
    ),
  };
}

/* ---------- The connections ---------- */

function buildGraph(db: DB, tree: Tree, named: Map<number, Hit[][]>, pending: NamedMatch[]): Graph {
  const rows = db
    .prepare(
      `SELECT d.id, d.hash, COALESCE(NULLIF(des.title, ''), d.name) AS title, ${typeSql()} AS type,
              d.thumbnail, des.abstract,
              ${yearSql()} AS year,
              COALESCE(${placeSql()}, (SELECT l.name FROM entry a JOIN place l ON l.id = a.place_id
                                        WHERE a.document_id = d.id ORDER BY a.id LIMIT 1)) AS place
       FROM document d
       LEFT JOIN suggestion p ON p.document_id = d.id
       LEFT JOIN description des ON des.document_id = d.id
       WHERE d.present = 1
       ORDER BY des.document_id IS NULL, d.id`,
    )
    .all() as Array<Omit<Doc, 'people' | 'crowded'> & { hash: string }>;

  const docs = new Map<number, Doc>();
  // Copies of one file are one document: twice the same page is not two
  // coincidences. The one described stands for the rest.
  const first = new Map<string, Doc>();
  const docOf = new Map<number, Doc>();
  for (const { hash, ...r } of rows) {
    let doc = first.get(hash);
    if (!doc) {
      const year = isPlausibleYear(r.year) ? r.year : null;
      doc = { ...r, title: r.title.replace(/\.[A-Za-z0-9]{1,5}$/, ''), year, place: r.place?.trim() || null, people: new Map(), crowded: false };
      first.set(hash, doc);
      docs.set(doc.id, doc);
    }
    docOf.set(r.id, doc);
  }

  const names = new Map<string, string>();
  const rank = { certain: 3, probable: 2, uncertain: 1 };
  const add = (doc: Doc | undefined, person: string, tie: Tie): void => {
    if (!doc) return;
    const before = doc.people.get(person);
    const better =
      !before ||
      (tie.linked && !before.linked) ||
      (tie.linked === before.linked && rank[tie.certainty] > rank[before.certainty]);
    if (better) doc.people.set(person, tie);
  };

  // What was linked by hand.
  const links = db
    .prepare(
      `SELECT x.document_id, pe.id, pe.gramps_id, pe.name,
              (SELECT MIN(CASE v.certainty WHEN 'certain' THEN 1 WHEN 'probable' THEN 2 ELSE 3 END)
                 FROM link v JOIN entry a ON a.id = v.entry_id
                WHERE v.person_id = pe.id AND a.document_id = x.document_id) AS certainty
       FROM (${PERSON_DOCUMENTS}) x JOIN person pe ON pe.id = x.person_id`,
    )
    .all() as Array<{ document_id: number; id: number; gramps_id: string | null; name: string; certainty: number | null }>;
  for (const l of links) {
    const id = l.gramps_id ?? `#${l.id}`;
    names.set(id, l.name);
    const certainty = (['certain', 'probable', 'uncertain'] as const)[(l.certainty ?? 1) - 1]!;
    add(docOf.get(l.document_id), id, { linked: true, certainty, why: null, excerpt: null, role: null });
  }

  const rejected = new Map<Doc, Set<string>>();
  for (const r of db.prepare('SELECT document_id, gramps_id FROM match_rejection').all() as Array<{
    document_id: number; gramps_id: string;
  }>) {
    const doc = docOf.get(r.document_id);
    if (doc) rejected.set(doc, (rejected.get(doc) ?? new Set()).add(r.gramps_id));
  }
  const nobody: ReadonlySet<string> = new Set();

  // Who the name of the file is about. With several candidates as good as
  // each other there is no saying which, and that is for the People screen.
  for (const m of pending) {
    const doc = docOf.get(m.document);
    if (!doc) continue;
    for (const { candidates: [best, next] } of m.people) {
      if (!best || best.certainty === 'uncertain' || next?.certainty === best.certainty) continue;
      if (rejected.get(doc)?.has(best.gramps_id)) continue;
      // «Other» says nothing of what they are there, and it would count as
      // holding their own record in «What is missing»: that is asked for.
      const role = m.role === 'other' ? null : m.role;
      add(doc, best.gramps_id, { linked: false, certainty: best.certainty, why: best.why, excerpt: null, role });
    }
  }

  // Who else the document names.
  for (const [id, parts] of named) {
    const doc = docOf.get(id);
    if (!doc) continue;
    // The year of a book is when it was printed, not when they lived.
    const isRecord = doc.type !== null && doc.type !== 'unknown' && !isNonRecordType(doc.type);
    const context: Context = {
      year: isRecord ? doc.year : null,
      span: tree.span,
      relatives: tree.relatives,
      name: tree.name,
      rejected: rejected.get(doc) ?? nobody,
      usual: tree.finder.usual,
    };
    for (const hits of parts) {
      for (const n of whoIsNamed(hits, context)) {
        const before = doc.people.get(n.gramps_id);
        // The text does not say the role, but the name of the file may have.
        const role = before?.role ?? null;
        const tie: Tie = { linked: false, certainty: n.certainty, why: n.why, excerpt: n.excerpt, role };
        // Linked by hand, or read in the name too: the text is what can be shown.
        if (before && !before.excerpt) before.excerpt = n.excerpt;
        add(doc, n.gramps_id, tie);
      }
    }
  }

  const byPerson = new Map<string, Doc[]>();
  for (const doc of docs.values()) {
    doc.crowded = doc.people.size > CROWD;
    for (const id of doc.people.keys()) {
      if (!names.has(id)) names.set(id, tree.name(id));
      byPerson.set(id, [...(byPerson.get(id) ?? []), doc]);
    }
  }
  const byPlace = new Map<string, number>();
  for (const { place } of docs.values()) if (place) byPlace.set(plain(place), (byPlace.get(plain(place)) ?? 0) + 1);
  return { docs, docOf, names, byPerson, byPlace };
}

/* ---------- Where to look ---------- */

const brief = (d: Doc) => ({ id: d.id, title: d.title, type: d.type, year: d.year });
const byYear = (a: Doc, b: Doc): number => (a.year ?? 9999) - (b.year ?? 9999) || a.id - b.id;

function findings(g: Graph, tree: Tree) {
  const person = (id: string) => ({ id, name: g.names.get(id) ?? id });

  // People found together more than once whom the tree does not tie closely.
  const pairs = new Map<string, { a: string; b: string; docs: Doc[]; doubtful: number }>();
  const seen = new Map<string, Set<string>>();
  for (const d of [...g.docs.values()].sort(byYear)) {
    if (d.crowded || STUDIES.has(d.type)) continue;
    const ids = [...d.people.keys()].filter((id) => tree.names.has(id)).sort();
    for (const [i, a] of ids.entries()) {
      for (const b of ids.slice(i + 1)) {
        const key = `${a} ${b}`;
        const p = pairs.get(key) ?? { a, b, docs: [], doubtful: 0 };
        pairs.set(key, p);
        // The two pages of one record are not two coincidences.
        const records = seen.get(key) ?? new Set();
        seen.set(key, records);
        const record = d.title.replace(/\s+\d{1,2}$/, '');
        if (records.has(record)) continue;
        records.add(record);
        p.docs.push(d);
        if ([a, b].some((x) => d.people.get(x)!.certainty === 'uncertain')) p.doubtful++;
      }
    }
  }
  // Whoever coincides in the very same documents is one finding, not one for
  // each pair: the couple and the godfather of all their children.
  const groups = new Map<string, { people: Set<string>; docs: Doc[]; sure: number }>();
  for (const p of pairs.values()) {
    if (p.docs.length < 2 || tree.kin(p.a, p.b) !== null) continue;
    const key = p.docs.map((d) => d.id).join();
    const sure = p.docs.length - p.doubtful;
    const group = groups.get(key) ?? { people: new Set(), docs: p.docs, sure };
    groups.set(key, group);
    group.people.add(p.a).add(p.b);
    group.sure = Math.max(group.sure, sure);
  }
  const together = [...groups.values()]
    .sort((x, y) => y.sure - x.sure || y.docs.length - x.docs.length || x.people.size - y.people.size)
    .map((x) => ({
      // First whoever the tree ties to fewest of the others: they are the
      // reason to look, and whom the map is drawn around.
      people: [...x.people]
        .map((id) => ({ id, ties: [...x.people].filter((other) => tree.kin(id, other) !== null).length }))
        .sort((a, b) => a.ties - b.ties)
        .map(({ id }) => person(id)),
      documents: x.docs.map(brief),
      // Fewer than two are beyond doubt: it may be a namesake.
      doubtful: x.sure < 2,
    }));

  // Documents that name people of the tree and are linked to none.
  const unlinked = [...g.docs.values()]
    .filter((d) => !d.crowded && [...d.people.values()].every((t) => !t.linked))
    .map((d) => ({ d, who: [...d.people].filter(([, t]) => t.excerpt).map(([id]) => id) }))
    .filter((x) => x.who.length >= 2)
    .sort((x, y) => y.who.length - x.who.length || byYear(x.d, y.d))
    .map(({ d, who }) => ({ document: brief(d), people: who.map(person) }));

  // People in a document of a place where the tree has nothing of theirs.
  const elsewhere = new Map<string, { id: string; place: string; docs: Doc[] }>();
  for (const d of g.docs.values()) {
    if (d.crowded || !d.place) continue;
    for (const [id, t] of d.people) {
      if (t.certainty === 'uncertain' || !tree.places.has(id) || tree.wasIn(id, d.place)) continue;
      const key = `${id} ${plain(d.place)}`;
      const e = elsewhere.get(key) ?? { id, place: d.place, docs: [] };
      elsewhere.set(key, e);
      e.docs.push(d);
    }
  }
  const places = [...elsewhere.values()]
    .sort((x, y) => y.docs.length - x.docs.length)
    .map((e) => ({ person: person(e.id), place: e.place, documents: e.docs.sort(byYear).map(brief) }));

  const some = <T>(list: T[]) => ({ total: list.length, list: list.slice(0, FINDINGS) });
  return { together: some(together), unlinked: some(unlinked), places: some(places) };
}

/* ---------- What is around something ---------- */

interface MapNode {
  key: string;
  kind: 'person' | 'document' | 'place';
  id: string;
  label: string;
  /** 0 the centre, 1 what is next to it, 2 what is beyond. */
  ring: 0 | 1 | 2;
  /** What someone is to the person at the centre. */
  kin?: Kin | 'close' | null;
  type?: string | null;
  year?: number | null;
  /** How many people a compilation names, when it connects nobody. */
  crowd?: number;
  /** For the card of a document. */
  place?: string | null;
  thumbnail?: string | null;
  abstract?: string | null;
  names?: string[];
  /** In how many documents a person or a place is. */
  documents?: number;
}

interface MapLine extends Partial<Tie> {
  from: string;
  to: string;
}

/** Enough of something to name it in a list and go to it. */
type Brief = Pick<MapNode, 'kind' | 'id' | 'label' | 'type' | 'year' | 'documents'>;

/** Something deduced about the centre, for it to be judged. */
type Check = Pick<Tie, 'certainty' | 'why' | 'excerpt' | 'role'> & { node: Brief };

interface AroundMap {
  center: MapNode;
  nodes: MapNode[];
  lines: MapLine[];
  /** Everything deduced about the centre, drawn or not. */
  check: Check[];
  /** What was left out of the drawing. */
  left: Brief[];
}

/** As much of an abstract as fits on a card. */
const SUMMARY = 220;

const docNode = (g: Graph, d: Doc, ring: 0 | 1 | 2): MapNode => ({
  key: `d${d.id}`, kind: 'document', id: String(d.id), label: d.title, ring, type: d.type, year: d.year,
  place: d.place, thumbnail: d.thumbnail,
  abstract: d.abstract && d.abstract.length > SUMMARY ? `${d.abstract.slice(0, SUMMARY).trimEnd()}…` : d.abstract,
  names: [...d.people.keys()].map((id) => g.names.get(id) ?? id),
  ...(d.crowded ? { crowd: d.people.size } : {}),
});
const personNode = (g: Graph, id: string, ring: 0 | 1 | 2): MapNode => ({
  key: `p${id}`, kind: 'person', id, label: g.names.get(id) ?? id, ring,
  documents: g.byPerson.get(id)?.length ?? 0,
});
const placeNode = (g: Graph, name: string, ring: 0 | 1 | 2): MapNode => ({
  key: `l${plain(name)}`, kind: 'place', id: name, label: name, ring,
  documents: g.byPlace.get(plain(name)) ?? 0,
});

const briefOf = ({ kind, id, label, type, year, documents }: MapNode): Brief =>
  ({ kind, id, label, type, year, documents });

/** What of `nodes` is not among the `drawn`. */
const leftOut = (nodes: MapNode[], drawn: MapNode[]): Brief[] => {
  const keys = new Set(drawn.map((n) => n.key));
  return nodes.filter((n) => !keys.has(n.key)).map(briefOf);
};

const checkOf = (ties: Array<[MapNode, Tie]>): Check[] =>
  ties.flatMap(([node, { certainty, why, excerpt, role }]) =>
    why ? [{ node: briefOf(node), certainty, why, excerpt, role }] : []);

const weight = (t: Tie): number => (t.linked ? 10 : 0) + { certain: 3, probable: 2, uncertain: 1 }[t.certainty];

function aroundPerson(g: Graph, tree: Tree, id: string, room: Room): AroundMap | null {
  const name = g.names.get(id) ?? tree.names.get(id);
  if (!name) return null;
  const center: MapNode = { ...personNode(g, id, 0), label: name };
  const all = [...(g.byPerson.get(id) ?? [])].sort(
    (a, b) =>
      Number(a.crowded) - Number(b.crowded) ||
      weight(b.people.get(id)!) - weight(a.people.get(id)!) ||
      byYear(a, b),
  );
  const docs = all.slice(0, room.first).sort(byYear);

  /** Who else is in those documents, and where they are from. */
  const around = (from: Doc[]) => {
    const others = new Map<string, Doc[]>();
    const places = new Map<string, { node: MapNode; docs: Doc[] }>();
    for (const d of from) {
      if (d.crowded) continue;
      for (const other of d.people.keys()) if (other !== id) others.set(other, [...(others.get(other) ?? []), d]);
      if (d.place) {
        const n = placeNode(g, d.place, 2);
        const p = places.get(n.key) ?? { node: n, docs: [] };
        places.set(n.key, p);
        p.docs.push(d);
      }
    }
    return {
      people: [...others].sort((a, b) => b[1].length - a[1].length),
      places: [...places.values()].sort((a, b) => b.docs.length - a.docs.length),
    };
  };
  const near = around(docs);
  const shownPlaces = near.places.slice(0, room.places);
  const shown = near.people.slice(0, room.second - shownPlaces.length);
  const drawn = [
    ...docs.map((d) => docNode(g, d, 1)),
    ...shown.map(([other]) => ({ ...personNode(g, other, 2), kin: tree.kin(id, other) })),
    ...shownPlaces.map((p) => p.node),
  ];
  const whole = around(all);

  return {
    center,
    nodes: drawn,
    lines: [
      ...docs.map((d) => ({ from: center.key, to: `d${d.id}`, ...d.people.get(id)! })),
      ...shown.flatMap(([other, theirs]) =>
        theirs.map((d) => ({ from: `d${d.id}`, to: `p${other}`, ...d.people.get(other)! }))),
      ...shownPlaces.flatMap((p) => p.docs.map((d) => ({ from: `d${d.id}`, to: p.node.key }))),
    ],
    check: checkOf(all.map((d) => [docNode(g, d, 1), d.people.get(id)!])),
    left: leftOut(
      [
        ...all.map((d) => docNode(g, d, 1)),
        ...whole.people.map(([other]) => personNode(g, other, 2)),
        ...whole.places.map((p) => p.node),
      ],
      drawn,
    ),
  };
}

function aroundDocument(g: Graph, tree: Tree, id: number, room: Room): AroundMap | null {
  const doc = g.docOf.get(id);
  if (!doc) return null;
  const center = docNode(g, doc, 0);
  const all = [...doc.people].sort((a, b) => weight(b[1]) - weight(a[1]));
  const people = all.slice(0, room.first);

  /** The other documents of those people, those that share most first. */
  const sharing = (from: Array<[string, Tie]>): Array<[Doc, string[]]> => {
    const others = new Map<Doc, string[]>();
    for (const [person] of from) {
      for (const d of g.byPerson.get(person) ?? []) {
        if (d !== doc && !d.crowded) others.set(d, [...(others.get(d) ?? []), person]);
      }
    }
    return [...others].sort((a, b) => b[1].length - a[1].length || byYear(a[0], b[0]));
  };
  const shown = sharing(people).slice(0, room.second);
  const place = doc.place ? placeNode(g, doc.place, 1) : null;
  const drawn = [
    ...people.map(([person]) => personNode(g, person, 1)),
    ...(place ? [place] : []),
    ...shown.map(([d]) => docNode(g, d, 2)),
  ];

  return {
    center,
    nodes: drawn,
    lines: [
      ...people.map(([person, tie]) => ({ from: center.key, to: `p${person}`, ...tie })),
      ...(place ? [{ from: center.key, to: place.key }] : []),
      ...shown.flatMap(([d, who]) =>
        who.map((person) => ({ from: `p${person}`, to: `d${d.id}`, ...d.people.get(person)! }))),
    ],
    check: checkOf(all.map(([person, tie]) => [personNode(g, person, 1), tie])),
    left: leftOut(
      [...all.map(([person]) => personNode(g, person, 1)), ...sharing(all).map(([d]) => docNode(g, d, 2))],
      drawn,
    ),
  };
}

/** A place, those most seen in it, and where else each of them is seen. */
function aroundPlace(g: Graph, name: string, room: Room): AroundMap | null {
  const key = plain(name);
  const here = [...g.docs.values()].filter((d) => d.place && !d.crowded && plain(d.place) === key);
  if (!key || here.length === 0) return null;
  const center = placeNode(g, here[0]!.place!, 0);

  const count = new Map<string, number>();
  for (const d of here) for (const id of d.people.keys()) count.set(id, (count.get(id) ?? 0) + 1);
  const ranked = [...count].sort((a, b) => b[1] - a[1]);
  const people = ranked.slice(0, room.first).map(([id]) => id);

  /** Where else those people are seen, the most shared first. */
  const elsewhere = (from: string[]) => {
    const beyond = new Map<string, { node: MapNode; people: Set<string> }>();
    for (const id of from) {
      for (const d of g.byPerson.get(id)!) {
        if (!d.place || d.crowded || plain(d.place) === key) continue;
        const n = placeNode(g, d.place, 2);
        const p = beyond.get(n.key) ?? { node: n, people: new Set() };
        beyond.set(n.key, p);
        p.people.add(id);
      }
    }
    return [...beyond.values()].sort((a, b) => b.people.size - a.people.size);
  };
  const shown = elsewhere(people).slice(0, room.second);
  const everyone = ranked.map(([id]) => id);
  const drawn = [...people.map((id) => personNode(g, id, 1)), ...shown.map((p) => p.node)];
  return {
    center,
    nodes: drawn,
    lines: [
      ...people.map((id) => ({ from: center.key, to: `p${id}` })),
      ...shown.flatMap((p) => [...p.people].map((id) => ({ from: `p${id}`, to: p.node.key }))),
    ],
    check: [],
    left: leftOut(
      [...everyone.map((id) => personNode(g, id, 1)), ...elsewhere(everyone).map((p) => p.node)],
      drawn,
    ),
  };
}
