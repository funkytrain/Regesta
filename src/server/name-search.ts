/** Finding a person by what is being typed. */

import { profile } from '../indexer/profile.js';

/** Words of a name or a query, without accents or capitals. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[\s,.-]+/)
    .filter(Boolean);
}

/**
 * How well a name answers a query: 0 when it holds it as typed, 1 when it
 * holds every word of it in any order, null when it does not.
 *
 * The connectors between surnames count on neither side: the same person is
 * written 'Urrutia Salcedo' and 'Urrutia i Salcedo'.
 */
export function nameSearch(query: string): (name: string) => 0 | 1 | null {
  const connectors = new Set((profile().surnameConnectors ?? []).flatMap(wordsOf));
  const telling = (text: string): string[] => {
    const all = wordsOf(text);
    const rest = all.filter((w) => !connectors.has(w));
    // A query of nothing but a connector is still a query for those letters.
    return rest.length > 0 ? rest : all;
  };
  const wanted = telling(query);
  const phrase = wanted.join(' ');

  return (name) => {
    if (wanted.length === 0) return null;
    const theirs = telling(name).join(' ');
    if (theirs.includes(phrase)) return 0;
    return wanted.every((w) => theirs.includes(w)) ? 1 : null;
  };
}
