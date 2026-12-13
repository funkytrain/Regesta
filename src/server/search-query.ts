/**
 * Turns what is typed in the search box into full-text queries.
 *
 * Words can come in any order and with others in between, so that 'María
 * García' finds 'María Antonia García'. Text in quotes is searched as it is.
 *
 * Besides, for the spellings no rule foresees:
 *
 * - `%` or `*` stand for any letters, none included: `ECHE%RRIA` finds
 *   ECHEVERRIA and ECHEBARRIA;
 * - `?` or `_` for exactly one: `GONZAL?Z` finds GONZALEZ and GONZALES;
 * - `-word` leaves out the documents that have it: `GARCIA -MATRIMONIO`;
 * - `O`, `OR` or `|` between two words is enough with either:
 *   `PADRON O CENSO`.
 *
 * The full-text index only knows how a word starts, so a word with letters
 * missing in the middle is looked up in the list of every word indexed, and
 * the query asks for those that fit.
 */

import { matchKey } from '../indexer/filename-parser.js';

export interface TextQuery {
  /** For `search`: the name of the file and what was written about it. Null if only words are left out. */
  described: string | null;
  /** For `document_search`: the text inside the documents. */
  contents: string | null;
  /** The words that leave a document out, for both. */
  excluded: string | null;
  /** The words each pattern stood for, to say so on screen. */
  expanded: Array<{ pattern: string; words: string[]; more: boolean }>;
  /** A pattern fits no word at all: nothing can be found. */
  none: boolean;
}

/** The indexed words that fit a GLOB pattern, the commonest first. */
export type Vocabulary = (glob: string, limit: number) => string[];

/**
 * How many words may come in between, inside a document. A register of two
 * hundred pages holds every name and every surname somewhere: what matters is
 * finding them together.
 */
const DISTANCE = 10;

/** Beyond this many ways of spelling it all, they are not combined. */
const MAX_COMBINATIONS = 32;

/** Beyond this many words fitting a pattern, the commonest are taken. */
const MAX_WORDS = 200;

const OR = new Set(['O', 'OR', '|']);

const quoted = (text: string): string => `"${text}"`;

/** All the ways of taking one option from each list. */
function combine(lists: string[][]): string[][] {
  return lists.reduce<string[][]>(
    (done, options) => done.flatMap((d) => options.map((o) => [...d, o])),
    [[]],
  );
}

const WILD = /[%*?_]/;

/**
 * A pattern as the index writes its words: lowercase, without accents, and
 * with the wildcards of GLOB. Null if it has nothing to look for.
 */
export function globOf(pattern: string): string | null {
  const glob = pattern
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[%*]+/g, '*')
    .replace(/[?_]/g, '?')
    .replace(/[^\p{L}\p{N}*?]/gu, '');
  return /[\p{L}\p{N}]/u.test(glob) ? glob : null;
}

interface Term {
  text: string;
  isPhrase: boolean;
  negated: boolean;
  /** Joined to the one before by O / OR / |. */
  either: boolean;
}

function terms(input: string): Term[] {
  const out: Term[] = [];
  let negated = false;
  let either = false;
  for (const m of input.matchAll(/"([^"]*)"|\||[^\s"|]+/g)) {
    const isPhrase = m[1] !== undefined;
    let text = m[1] ?? m[0];
    if (!isPhrase && OR.has(text.toUpperCase())) {
      either = out.length > 0;
      continue;
    }
    // All the words are required anyway.
    if (!isPhrase && text === 'AND') continue;
    if (!isPhrase && text.startsWith('-')) {
      text = text.slice(1);
      // '-' alone leaves out the phrase that follows it.
      if (!text) {
        negated = true;
        continue;
      }
      negated = true;
    }
    if (/[\p{L}\p{N}]/u.test(text)) out.push({ text, isPhrase, negated, either: either && !negated });
    negated = false;
    either = false;
  }
  return out;
}

/** Returns null if there is nothing to search for. */
export function textQuery(input: string, vocabulary?: Vocabulary): TextQuery | null {
  const all = terms(input);
  if (all.length === 0) return null;
  const expanded: TextQuery['expanded'] = [];
  const lastPositive = all.findLast((t) => !t.negated);

  /** The ways one term may be written in the index. */
  const optionsOf = (t: Term): string[] => {
    if (t.isPhrase) return [quoted(t.text)];
    if (WILD.test(t.text)) {
      const glob = globOf(t.text);
      if (!glob) return [];
      // Only the end missing: the index can do that itself.
      if (/^[^*?]+\*$/.test(glob)) return [`${quoted(glob.slice(0, -1))}*`];
      const found = vocabulary?.(glob, MAX_WORDS + 1) ?? [];
      const words = found.slice(0, MAX_WORDS);
      expanded.push({ pattern: t.text, words, more: found.length > MAX_WORDS });
      return words.map(quoted);
    }
    // The last word may be half typed.
    const end = t === lastPositive && t === all.at(-1) ? '*' : '';
    // Besides the word, its match key: 'Isabel' also finds 'Ysabel'.
    const spellings = new Set([t.text.toUpperCase(), matchKey(t.text)].filter(Boolean));
    return [...spellings].map((s) => quoted(s) + end);
  };

  // Each group is one word required, in any of the ways it may be written.
  const groups: string[][] = [];
  const left: string[] = [];
  for (const t of all) {
    const options = optionsOf(t);
    if (t.negated) left.push(...options);
    else if (t.either && groups.length) groups.at(-1)!.push(...options);
    else groups.push(options);
  }
  // A word required that the index does not have, in any of its forms.
  if (groups.some((g) => g.length === 0) || (groups.length === 0 && left.length === 0)) {
    return { described: null, contents: null, excluded: null, expanded, none: true };
  }
  const required = groups;

  const described = required.length ? required.map((o) => `(${o.join(' OR ')})`).join(' AND ') : null;

  let contents: string | null = null;
  if (required.length) {
    const ways = required.reduce((n, o) => n * o.length, 1);
    contents =
      ways <= MAX_COMBINATIONS
        ? combine(required)
            .map((c) => (c.length === 1 ? c[0]! : `NEAR(${c.join(' ')}, ${DISTANCE})`))
            .join(' OR ')
        // Too many to try each together: each anywhere in the document.
        : described;
  }

  return {
    described,
    contents,
    excluded: left.length ? left.join(' OR ') : null,
    expanded,
    none: false,
  };
}
