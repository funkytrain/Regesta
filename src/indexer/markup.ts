/**
 * Taking the markup out of HTML, in a time that grows with its length.
 *
 * A regular expression does this in one line, but when something is opened and
 * never closed it looks for the end again from every opening. A page of 60 KB
 * was enough to leave the server unresponsive for ten seconds. Here, what is
 * known not to be closed is not looked for twice.
 */

/** Replaces the comments. One that is not closed is left as it is. */
export function replaceComments(html: string, by: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const start = html.indexOf('<!--', from);
    const end = start < 0 ? -1 : html.indexOf('-->', start + 4);
    // With no end after this one, there is none after the next ones either.
    if (end < 0) return out + html.slice(from);
    out += html.slice(from, start) + by;
    from = end + 3;
  }
}

/**
 * Replaces the elements with those names together with what they hold, up to
 * the first closing tag. One that is not closed is left as it is.
 */
export function replaceElements(html: string, names: readonly string[], by: string): string {
  const opening = new RegExp(`<(${names.join('|')})\\b`, 'gi');
  const closing = new Map(names.map((n) => [n, new RegExp(`</${n}\\s*>`, 'gi')]));

  let out = '';
  let from = 0;
  for (let m = opening.exec(html); m; m = opening.exec(html)) {
    const name = m[1]!.toLowerCase();
    const close = closing.get(name);
    if (!close) continue; // already known not to be closed from here on
    close.lastIndex = opening.lastIndex;
    if (!close.test(html)) {
      closing.delete(name);
      continue;
    }
    out += html.slice(from, m.index) + by;
    from = opening.lastIndex = close.lastIndex;
  }
  return out + html.slice(from);
}

/** Where the tag that starts there ends, or -1 if it is not closed. */
function endOfTag(html: string, start: number): number {
  const mark = /[>"']/g;
  mark.lastIndex = start + 1;
  for (let m = mark.exec(html); m; m = mark.exec(html)) {
    if (m[0] === '>') return mark.lastIndex;
    const quote = html.indexOf(m[0], mark.lastIndex);
    if (quote < 0) return -1;
    mark.lastIndex = quote + 1;
  }
  return -1;
}

/**
 * Replaces the tags, whose quoted attributes may contain '>'. One that is not
 * closed is left as it is.
 */
export function replaceTags(html: string, by: string): string {
  const mark = /["']|<(?=[a-z/!?])/gi;
  /**
   * The quote each tag found not to be closed is inside of at this point, or
   * '' if none. A '<' outside the quotes of one of them would go the same way
   * to the end, so it is not closed either. There are three at most: two that
   * were inside the same would be the same.
   */
  const unclosed: string[] = [];

  let out = '';
  let from = 0;
  for (let m = mark.exec(html); m; m = mark.exec(html)) {
    if (m[0] !== '<') {
      for (let i = 0; i < unclosed.length; i++) {
        if (unclosed[i] === '') unclosed[i] = m[0];
        else if (unclosed[i] === m[0]) unclosed[i] = '';
      }
      continue;
    }
    if (m.index < from || unclosed.includes('')) continue;

    const end = endOfTag(html, m.index);
    if (end < 0) {
      unclosed.push('');
      continue;
    }
    out += html.slice(from, m.index) + by;
    from = end;
    // With some unclosed, the quotes inside this tag count for them.
    if (unclosed.length === 0) mark.lastIndex = end;
  }
  return out + html.slice(from);
}
