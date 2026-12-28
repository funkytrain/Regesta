/**
 * Who of the tree is named inside a text.
 *
 * The file name says who a document is about; its text also says who else is
 * there: the parents, the godfather, a neighbour. Finding them is what lets
 * two documents be connected through somebody neither is about.
 *
 * What is found is a name, not a person. Within one lineage the same names
 * recur for generations, so a name only becomes a proposal when something
 * else backs it: nobody else in the tree bears it, the dates allow it, or a
 * close relative is named a few words away. With several namesakes and
 * nothing to choose between them, nobody is proposed.
 */

import { matchKey } from '../indexer/filename-parser.js';
import { profile } from '../indexer/profile.js';
import type { Why } from './matching.js';

/** A relative named further away than this, in words, backs nothing. */
const NEAR = 40;

/** What is shown around a name, on each side, for it to be judged. */
const AROUND = 90;

/** Places kept of each name in a text: enough to look for relatives near. */
const PLACES_KEPT = 30;

export interface TreeName {
  gramps_id: string;
  name: string;
  /** With the first surname alone, which is how many documents write it. */
  short?: string;
}

/** A name of the tree found in a text, before asking whose it is. */
export interface Hit {
  /** Those who bear exactly that name. */
  whole: string[];
  /** Those who bear it once their other surnames are left out. */
  short: string[];
  /** Words of the name, connectors aside. */
  length: number;
  /** In which word of the text it starts, each time. */
  at: number[];
  excerpt: string;
}

export interface Mention {
  gramps_id: string;
  certainty: 'probable' | 'uncertain';
  why: Why;
  excerpt: string;
}

interface Node {
  next: Map<string, Node>;
  whole: string[];
  short: string[];
}

const node = (): Node => ({ next: new Map(), whole: [], short: [] });

const WORD = /\p{L}[\p{L}\p{M}]*/gu;
const startsHigh = (w: string): boolean => /^\p{Lu}/u.test(w);
const allHigh = (w: string): boolean => w.length > 1 && w === w.toUpperCase();

/** Words follow on when only a space, a hyphen or one line break parts them. */
const joined = (between: string): boolean => /^[ \t\u00a0-]*(\r?\n)?[ \t\u00a0]*$/.test(between) && between.length <= 6;

/** The names of the tree, arranged for looking for all of them at once. */
export class NameFinder {
  private root = node();
  private keys = new Map<string, string>();
  /** Words the tree writes between surnames: 'de', 'la', 'y'. */
  private particles = new Set<string>();
  private given = new Set<string>();
  private surnames = new Set<string>();
  /** How many words a name usually has in this tree. */
  readonly usual: number;

  constructor(people: TreeName[]) {
    // Which are the small words of a name depends on the language, and the
    // tree itself says it: they are the short ones it writes in lower case.
    const small = new Map<string, number>();
    for (const p of people) {
      for (const w of p.name.match(WORD) ?? []) {
        if (w.length > 3) continue;
        const k = this.key(w);
        small.set(k, (small.get(k) ?? 0) + (startsHigh(w) ? -1 : 1));
      }
    }
    for (const [k, n] of small) if (n > 0) this.particles.add(k);
    for (const w of profile().surnameConnectors ?? []) this.particles.add(this.key(w));

    const lengths: number[] = [];
    for (const p of people) {
      const whole = this.keysOf(p.name);
      // A given name alone, or a surname, is nobody in particular.
      if (whole.length < 2) continue;
      lengths.push(whole.length);
      this.given.add(whole[0]!);
      for (const w of whole.slice(1)) this.surnames.add(w);
      this.add(whole, p.gramps_id, 'whole');
      const short = p.short ? this.keysOf(p.short) : [];
      if (short.length >= 2 && short.length < whole.length) this.add(short, p.gramps_id, 'short');
    }
    lengths.sort((a, b) => a - b);
    this.usual = lengths[Math.floor(lengths.length / 2)] ?? 2;
  }

  /** The match key of a word. Kept: a text repeats the same few thousand. */
  private key(word: string): string {
    let k = this.keys.get(word);
    if (k === undefined) this.keys.set(word, (k = matchKey(word)));
    return k;
  }

  private keysOf(name: string): string[] {
    return (name.match(WORD) ?? []).map((w) => this.key(w)).filter((k) => k && !this.particles.has(k));
  }

  private add(words: string[], id: string, as: 'whole' | 'short'): void {
    let n = this.root;
    for (const w of words) {
      let next = n.next.get(w);
      if (!next) n.next.set(w, (next = node()));
      n = next;
    }
    if (!n[as].includes(id)) n[as].push(id);
  }

  /** Every name of the tree in a text, the longest that fits each time. */
  find(text: string): Hit[] {
    const words: Array<{ text: string; key: string; from: number; to: number }> = [];
    for (const m of text.matchAll(WORD)) {
      words.push({ text: m[0], key: this.key(m[0]), from: m.index, to: m.index + m[0].length });
    }
    const together = (i: number): boolean =>
      i > 0 && i < words.length && joined(text.slice(words[i - 1]!.to, words[i]!.from));

    const found = new Map<Node, Hit>();
    for (let i = 0; i < words.length; i++) {
      if (!startsHigh(words[i]!.text) || !this.root.next.has(words[i]!.key)) continue;

      let n: Node = this.root;
      let best: { node: Node; end: number; length: number } | null = null;
      for (let j = i, length = 0; j < words.length; j++) {
        if (j > i && !together(j)) break;
        const next = n.next.get(words[j]!.key);
        if (next) {
          n = next;
          length++;
          if (n.whole.length || n.short.length) best = { node: n, end: j, length };
        } else if (j === i || !this.particles.has(words[j]!.key)) break;
      }
      if (!best) continue;

      if (this.goesOn(words, best.end + 1, together(best.end + 1)) || this.isMiddle(words, i, together(i))) {
        i = best.end;
        continue;
      }

      let hit = found.get(best.node);
      if (!hit) {
        hit = {
          whole: best.node.whole,
          short: best.node.short,
          length: best.length,
          at: [],
          excerpt: excerpt(text, words[i]!.from, words[best.end]!.to),
        };
        found.set(best.node, hit);
      }
      if (hit.at.length < PLACES_KEPT) hit.at.push(i);
      i = best.end;
    }
    return [...found.values()];
  }

  /**
   * 'Juan Soler Ferrandis' is not 'Juan Soler': another surname follows. All
   * in capitals, what follows may be any word, so it has to be a surname.
   */
  private goesOn(words: Array<{ text: string; key: string }>, i: number, follows: boolean): boolean {
    const w = words[i];
    if (!follows || !w || !startsHigh(w.text)) return false;
    return !allHigh(w.text) || this.surnames.has(w.key);
  }

  /** 'Pedro Juan Soler' is not 'Juan Soler': a given name comes before. */
  private isMiddle(words: Array<{ text: string; key: string }>, i: number, follows: boolean): boolean {
    const w = words[i - 1];
    return follows && !!w && startsHigh(w.text) && this.given.has(w.key);
  }
}

/** The text around a name, cut between words. */
function excerpt(text: string, from: number, to: number): string {
  let a = Math.max(0, from - AROUND);
  let b = Math.min(text.length, to + AROUND);
  if (a > 0) a = Math.min(from, text.indexOf(' ', a) + 1 || from);
  if (b < text.length) b = Math.max(to, text.lastIndexOf(' ', b));
  const cut = text.slice(a, b).replace(/\s+/g, ' ').trim();
  return `${a > 0 ? '… ' : ''}${cut}${b < text.length ? ' …' : ''}`;
}

export interface Context {
  /** Year of the record; null when unknown or when it is no record. */
  year: number | null;
  /** First and last year the tree dates of someone. */
  span: (id: string) => { first: number; last: number } | null;
  /** Parents, children, spouses and siblings. */
  relatives: (id: string) => ReadonlySet<string>;
  name: (id: string) => string;
  /** Those ruled out by hand for this document. */
  rejected: ReadonlySet<string>;
  /** How many words a name usually has in the tree. */
  usual: number;
}

/**
 * Whether someone can be named in a record of that year. They are named long
 * after dying, as the father of the groom or the owner of a neighbouring
 * house, but never before being born.
 */
function fits(year: number | null, span: { first: number; last: number } | null): boolean {
  if (year === null || !span) return true;
  return year >= span.first - 1 && year <= Math.max(span.first + 100, span.last + 60);
}

/** Decides whose are the names found in one text. */
export function whoIsNamed(hits: Hit[], ctx: Context): Mention[] {
  const possible = hits.map((h) => {
    const able = (ids: string[]): string[] =>
      ids.filter((id) => !ctx.rejected.has(id) && fits(ctx.year, ctx.span(id)));
    const whole = able(h.whole);
    // Whoever bears the name to the letter comes first.
    return whole.length > 0 ? { ids: whole, whole: true } : { ids: able(h.short), whole: false };
  });

  /** A close relative of someone, named near one of the times they are. */
  const kinNear = (id: string, i: number): string | null => {
    const relatives = ctx.relatives(id);
    if (relatives.size === 0) return null;
    for (const [j, other] of possible.entries()) {
      if (j === i) continue;
      const kin = other.ids.find((o) => relatives.has(o));
      if (kin && hits[i]!.at.some((a) => hits[j]!.at.some((b) => Math.abs(a - b) <= NEAR))) return kin;
    }
    return null;
  };

  const out = new Map<string, Mention>();
  for (const [i, h] of hits.entries()) {
    const { ids, whole } = possible[i]!;
    const backed = ids.map((id) => ({ id, kin: kinNear(id, i) })).filter((x) => x.kin !== null);

    let found: Omit<Mention, 'excerpt'> | null = null;
    if (backed.length === 1) {
      const { id, kin } = backed[0]!;
      found = { gramps_id: id, certainty: 'probable', why: ['named close to {0}, of the same family in the tree', ctx.name(kin!)] };
    } else if (whole && ids.length === 1) {
      const id = ids[0]!;
      const dated = ctx.year !== null && ctx.span(id) !== null;
      // Shorter than names are in this tree, it says less than it seems.
      const says = h.length >= ctx.usual;
      found = {
        gramps_id: id,
        certainty: dated && says ? 'probable' : 'uncertain',
        why: !dated
          ? ['the only one in the tree with that name, but there are no dates to check it against']
          : says
            ? ['the only one in the tree with that name who could be named that year']
            : ['the only one in the tree with that name, but it is a short name and may be somebody else'],
      };
    }
    if (!found) continue;
    const before = out.get(found.gramps_id);
    if (!before || (before.certainty === 'uncertain' && found.certainty === 'probable')) {
      out.set(found.gramps_id, { ...found, excerpt: h.excerpt });
    }
  }
  return [...out.values()];
}
