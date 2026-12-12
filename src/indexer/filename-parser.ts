/**
 * File name reader.
 *
 * Many genealogical archives follow a naming convention that already encodes
 * a catalogue record. The reference corpus this parser was built against uses
 *
 *     RECORD TYPE + FULL NAME + YEAR [+ page number]
 *     'BAUTISMO YSABEL JOAN DEL PESSO PASTOR 1596 2.jpg'
 *
 * That name is a catalogue record in itself: type, person and date. This
 * module extracts it so the user is offered a pre-filled record, turning
 * cataloguing into reviewing rather than typing.
 *
 * The goal is NOT to rename anything. The existing names preserve the
 * spelling under which the name appears in the document ('YSABEL', not
 * 'Isabel'), which is historical evidence, not noise.
 *
 * The vocabulary -- which words name a baptism, which typos to tolerate,
 * which spellings are the same letter -- does not live here: it comes from
 * the archive profile, so another language or another convention needs a
 * JSON file and not a change to this code. What lives here is the machinery:
 * splitting the name into fields, finding the year, telling a page number
 * from a date, and weighing how reliable the reading is.
 */

import { compiled, profile, type RecordType } from './profile.js';

export type { RecordType };

export interface ParsedName {
  recordType: RecordType;
  /** Name as it appears in the file, with its spelling left untouched. */
  name: string | null;
  /** Second person, in records joining two (marriages, licences). */
  secondName: string | null;
  year: number | null;
  /** Last year of a span in the name ('1851-1898'); `year` is then the first. */
  endYear: number | null;
  /** Trailing numeric suffix: the page within a single document. */
  page: number | null;
  /** 0..1 — how reliable the reading is. */
  confidence: number;
  /** Reasons why the user should take a look at this record. */
  warnings: Warning[];
}

export type Warning =
  | 'no_year'
  | 'year_out_of_range'
  | 'unrecognised_type'
  | 'no_name'
  | 'typo_in_type'
  | 'flagged_by_user';

/**
 * Files that are not documents and should be ignored without fuss. These are
 * artefacts of the file system itself, not of any particular archive, so
 * they stay in the code.
 */
const IGNORE = /^(desktop\.ini|thumbs\.db|\.ds_store|.*\.csv)$/i;

/**
 * Year, month and day. All three are required: '1910-11' may just as well be a
 * span of years. '00' stands for an unknown month or day.
 */
const ISO_DATE = /(?<!\d)(\d{4})-(?:0\d|1[0-2])-(?:[0-2]\d|3[01])(?!\d)/;

/**
 * Two 4-digit years joined by a hyphen or a dash, with or without spaces:
 * '1851-1898', '1851–1898', '1851 - 1898'. Not part of a longer number.
 */
const YEAR_SPAN = /(?<!\d)(\d{4})\s*[-–—]\s*(\d{4}|\d{2})(?!\d)/;

export function isIgnorable(fileName: string): boolean {
  return IGNORE.test(fileName.trim());
}

/**
 * Folders that hold no describable documents. The Synology ones matter: every
 * snapshot under #snapshot is a full copy of the archive.
 *
 * The indexer, the watcher and the profile detector all read this one list.
 * When the watcher kept a copy of its own, it fell out of step, walked every
 * snapshot and ran the system out of file watchers.
 */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '@eaDir', '#recycle', '#snapshot']);

/** Whether a folder should be left out of indexing and watching. */
export function isSkippedFolder(name: string): boolean {
  return (name.startsWith('.') && name !== '.' && name !== '..') || SKIPPED_FOLDERS.has(name);
}

/**
 * Whether a path relative to the root falls inside a skipped folder. It takes
 * the relative path, not the absolute one: the root itself may live anywhere.
 */
export function inSkippedFolder(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).some(isSkippedFolder);
}

/** Skipped folder names, for queries that need them. */
export const SKIPPED_FOLDER_NAMES: readonly string[] = [...SKIPPED_FOLDERS];

/**
 * Whether the name looks like a certificate at all.
 *
 * Screenshots, camera files and offprints would otherwise fill the archive
 * with impossible years. When in doubt it is better not to read the name:
 * an empty record beats a false one. The patterns come from the profile.
 */
export function looksLikeCertificate(fileName: string): boolean {
  return !compiled().notRecords.some((p) => p.test(fileName));
}

/**
 * Reads a file name and returns whatever can be deduced from it.
 * Never throws: an unreadable name comes back with confidence 0 and its
 * warnings.
 */
export function parseName(fileName: string): ParsedName {
  const p = compiled();
  const warnings: Warning[] = [];

  // 1. Strip the extension. Accents are recomposed first: some file systems
  //    store 'Ó' as two characters, which no spelling in a profile matches.
  let rest = fileName.normalize('NFC').replace(/\.[A-Za-z0-9]{1,5}$/, '').trim();

  // 2. Set aside the user's own marks ('POSIBLE ...', 'ETIQUETAR ...').
  const mark = rest.match(p.userMarks);
  if (mark) {
    warnings.push('flagged_by_user');
    rest = rest.slice(mark[0].length).trim();
  }

  // An ISO date ('1907-07-07') is taken out whole, wherever it is. Left in, its
  // month and day would end up in the name, and a leading one would hide the
  // record type.
  let isoYear: number | null = null;
  let page: number | null = null;
  const iso = rest.match(ISO_DATE);
  if (iso?.index !== undefined) {
    isoYear = Number.parseInt(iso[1]!, 10);
    let after = rest.slice(iso.index + iso[0].length);
    const isoPage = after.match(/^\s+(\d{1,2})$/);
    if (isoPage) {
      page = Number.parseInt(isoPage[1]!, 10);
      after = '';
    }
    rest = `${rest.slice(0, iso.index)} ${after}`.replace(/^[\s_,-]+|[\s_,-]+$/g, '');
  }

  // 3. Identify the record type from the start of the name.
  //    A word like 'CERTIFICADO' or 'ACTA DE' may come first. It is set aside
  //    only if a record type follows: otherwise the name is left as it was.
  let recordType: RecordType = 'unknown';
  const lead = p.typePrefix ? (rest.match(p.typePrefix)?.[0] ?? '') : '';
  const afterLead = rest.slice(lead.length).trim();
  for (const [pattern, type, isTypo] of p.types) {
    const m = afterLead.match(pattern);
    if (m) {
      recordType = type;
      if (isTypo) warnings.push('typo_in_type');
      rest = afterLead.slice(m[0].length).trim();
      // 'NACIMIENTO DE LUIS PEREZ': the 'DE' is not part of the name.
      if (p.typeConnector) rest = rest.replace(p.typeConnector, '').trim();
      break;
    }
  }
  if (recordType === 'unknown') warnings.push('unrecognised_type');

  // 4. Split off the page suffix: ' 1596 2' → year 1596, page 2.
  //    The page is looked for first because it sits at the end and is the
  //    shorter of the two; searching for the year first could misread
  //    '1596 2'.
  const mPage = rest.match(/\s(\d{1,2})$/);
  if (mPage?.[1]) {
    const candidate = Number.parseInt(mPage[1], 10);
    // It is only a page if what precedes it looks like a year; otherwise that
    // stray number is probably part of the name.
    const before = rest.slice(0, mPage.index);
    // Or, with no year in the name, what precedes is the name itself: nobody
    // is called 'FLORENTINA RIESCO RODRIGUEZ 1'. Only once the type is known,
    // so that a loose '114-5' is not read as a page.
    if (/\b\d{4}\s*$/.test(before) || (recordType !== 'unknown' && /\p{L}\s*$/u.test(before))) {
      page = candidate;
      rest = before.trim();
    }
  }

  // 5. The year: the last group of exactly 4 digits.
  //    Four and not three, because archives also hold paginated material
  //    ('114-5.pdf', pages from journals and books) whose numbers are not
  //    dates.
  //    A full ISO date, if there was one, says the year more plainly.
  let year: number | null = isoYear;
  let endYear: number | null = null;

  // A span of years ('1851-1898', '1851 – 1898', '(1577-1727)') gives both
  // ends and is taken out whole, brackets included, so that no '1851-' is left
  // in the name. If the second year is earlier than the first it is not a
  // span we can trust: no year is guessed at all and the text stays as it is.
  let reversedSpan = false;
  if (year === null) {
    const span = rest.match(YEAR_SPAN);
    if (span?.index !== undefined) {
      const from = Number.parseInt(span[1]!, 10);
      let to = Number.parseInt(span[2]!, 10);
      // '1880-81': the end of the span in two digits, in the same century.
      const short = span[2]!.length === 2;
      if (short) {
        to += Math.floor(from / 100) * 100;
        if (to < from) to += 100;
      }
      // A two-digit end that does not go past the start is more likely a
      // month than a span: it is left alone.
      if (short && to <= from) {
        // not a span
      } else if (to >= from) {
        year = from;
        endYear = to;
        rest = `${rest.slice(0, span.index)} ${rest.slice(span.index + span[0].length)}`
          .replace(/\(\s*\)|\[\s*\]/g, ' ')
          .trim();
      } else {
        reversedSpan = true;
      }
    }
  }
  if (year === null && !reversedSpan) {
    const years = [...rest.matchAll(/\b(\d{4})\b/g)];
    const last = years.at(-1);
    if (last?.[1] !== undefined && last.index !== undefined) {
      year = Number.parseInt(last[1], 10);
      rest = (rest.slice(0, last.index) + ' ' + rest.slice(last.index + last[1].length)).trim();
    }
  }
  if (year === null) {
    warnings.push('no_year');
  } else if (
    year < p.yearMin ||
    year > p.yearMax ||
    (endYear !== null && (endYear < p.yearMin || endYear > p.yearMax))
  ) {
    // A baptism in 1165 does not exist in a parish register: it is nearly
    // always a mistyped digit. The value is kept and flagged, rather than
    // silently discarded.
    warnings.push('year_out_of_range');
  }

  // 6. What is left is the name (or the two names).
  const clean = rest.replace(/\s{2,}/g, ' ').trim();
  let name: string | null = clean || null;
  let secondName: string | null = null;

  if (clean) {
    const split = clean.match(p.joiners);
    // It is only split when the joiner leaves enough text on both sides; that
    // way 'FRANCISCA MARIA GERONIMA Y JUANA MARIA TERESA' is split, but a
    // name beginning with the joiner does not break the reading.
    if (split?.index !== undefined) {
      const left = clean.slice(0, split.index).trim();
      const right = clean.slice(split.index + split[0].length).trim();
      if (left.length >= 3 && right.length >= 3) {
        name = left;
        secondName = right;
      }
    }
  } else {
    warnings.push('no_name');
  }

  return {
    recordType,
    name,
    secondName,
    year,
    endYear,
    page,
    confidence: computeConfidence(recordType, name, year, warnings),
    warnings,
  };
}

/**
 * Confidence of the reading. It is what orders the review queue: the user
 * validates the high-confidence ones in bulk and spends their attention on
 * the rest.
 */
function computeConfidence(
  type: RecordType,
  name: string | null,
  year: number | null,
  warnings: readonly Warning[],
): number {
  let c = 0;
  if (type !== 'unknown') c += 0.45;
  if (name && name.length >= 5) c += 0.35;
  if (year !== null) c += 0.2;

  if (warnings.includes('year_out_of_range')) c -= 0.25;
  if (warnings.includes('typo_in_type')) c -= 0.05;
  if (warnings.includes('flagged_by_user')) c -= 0.15;

  return Math.max(0, Math.min(1, Number(c.toFixed(2))));
}

/**
 * Match key for a name: without diacritics, without punctuation and with
 * the historical spelling variants of the profile folded into a common form,
 * so that 'YSABEL' can be matched with 'ISABEL' or 'JUSEPA' with 'JOSEFA'.
 *
 * It does not alter the name that is displayed: it only produces the key used
 * for lookups.
 */
export function matchKey(name: string): string {
  let s = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ');

  // The order of the rules matters and belongs to the profile: consonant
  // clusters before vowels, so that 'JUSEPHA' reaches 'JOSEFA' instead of
  // stopping halfway.
  for (const [from, to] of compiled().rules) s = s.replace(from, to);

  return s.replace(/\s{2,}/g, ' ').trim();
}

/** Roles a person can hold in an entry, as declared by the profile. */
export function roles(): string[] {
  return profile().roles;
}
