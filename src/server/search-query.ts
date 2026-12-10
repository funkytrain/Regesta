/**
 * Turns what is typed in the search box into full-text queries.
 *
 * Words can come in any order and with others in between, so that 'María
 * García' finds 'María Antonia García'. Text in quotes is searched as it is.
 */

import { matchKey } from '../indexer/filename-parser.js';

export interface TextQuery {
  /** For `search`: the name of the file and what was written about it. */
  described: string;
  /** For `document_search`: the text inside the documents. */
  contents: string;
}

/**
 * How many words may come in between, inside a document. A register of two
 * hundred pages holds every name and every surname somewhere: what matters is
 * finding them together.
 */
const DISTANCE = 10;

/** Beyond this many ways of spelling it all, they are not combined. */
const MAX_COMBINATIONS = 32;

const quoted = (text: string): string => `"${text}"`;

/** All the ways of taking one option from each list. */
function combine(lists: string[][]): string[][] {
  return lists.reduce<string[][]>(
    (done, options) => done.flatMap((d) => options.map((o) => [...d, o])),
    [[]],
  );
}

/** Returns null if there is nothing to search for. */
export function textQuery(input: string): TextQuery | null {
  const terms = [...input.matchAll(/"([^"]+)"|[^\s"]+/g)]
    .map((m) => ({ text: m[1] ?? m[0], isPhrase: m[1] !== undefined }))
    .filter((t) => /[\p{L}\p{N}]/u.test(t.text))
    // All the words are required anyway.
    .filter((t) => t.isPhrase || t.text !== 'AND');
  if (terms.length === 0) return null;

  const options = terms.map(({ text, isPhrase }, i) => {
    if (isPhrase) return [quoted(text)];
    // The last word may be half typed.
    const end = i === terms.length - 1 ? '*' : '';
    // Besides the word, its match key: 'Isabel' also finds 'Ysabel'.
    const spellings = new Set([text.toUpperCase(), matchKey(text)].filter(Boolean));
    return [...spellings].map((s) => quoted(s) + end);
  });

  const described = options.map((o) => `(${o.join(' OR ')})`).join(' AND ');

  const ways = options.reduce((n, o) => n * o.length, 1);
  const combinations =
    ways <= MAX_COMBINATIONS
      ? combine(options)
      : [options.map((o) => o[0]!), options.map((o) => o.at(-1)!)];
  const contents = combinations
    .map((c) => (c.length === 1 ? c[0]! : `NEAR(${c.join(' ')}, ${DISTANCE})`))
    .join(' OR ');

  return { described, contents };
}
