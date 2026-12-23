/**
 * File name reader.
 *
 * Many genealogical archives follow a naming convention that already encodes
 * a catalogue record. The reference corpus this parser was built against uses
 *
 *     RECORD TYPE + FULL NAME + YEAR [+ page number]
 *     'BAUTISMO YSABEL MARIA DEL GROSSO SAURA 1583 2.jpg'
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

import { compiled, profile, PLACE_TYPES, type RecordType } from './profile.js';

export type { RecordType };

export interface ParsedName {
  recordType: RecordType;
  /** Name as it appears in the file, with its spelling left untouched. */
  name: string | null;
  /** Second person, in records joining two (marriages, licences). */
  secondName: string | null;
  /**
   * Place the record covers: in record types that name a place rather than a
   * person ('CENSO VALVERDE 1841'), or in others where it is cited after the
   * year ('BAUTISMO ANA GIL 1632, VALVERDE - SAN JUAN').
   */
  place: string | null;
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
 * A name downloaded from the web: lowercase words joined by hyphens,
 * 'la-villa-de-valverde-y-sus-senorios-1910.pdf'. The title of
 * an article or a book, never a certificate. It is the same in any language.
 */
const WEB_SLUG = /^[\p{Ll}\d]+(?:-[\p{Ll}\d]+){5,}(?:\.[A-Za-z0-9]{1,5})?$/u;

/**
 * A name a program made up: '0b7e5c2a-1d3f-4a6b-9c8d-2e4f6a8b0c1d.JPG'. Left
 * to be read, its '4518' becomes a year.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

/**
 * Files the user writes rather than collects: notes, letters to archives,
 * research plans. 'CONVERSACION CON PIERO LANZONI.txt' is about a person, but
 * it is not a record of one. With no record type, they name nobody.
 */
const NOTE_FILE = /\.(?:txt|md|rtf|doc|docx|odt|pages)$/i;

/**
 * Whether the name looks like a certificate at all.
 *
 * Screenshots, camera files and offprints would otherwise fill the archive
 * with impossible years. When in doubt it is better not to read the name:
 * an empty record beats a false one. The patterns come from the profile.
 */
export function looksLikeCertificate(fileName: string): boolean {
  const name = fileName.normalize('NFC').trim();
  if (WEB_SLUG.test(name) || UUID.test(name)) return false;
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

  // The '(1)' a browser or the file system adds to a second copy is not part
  // of the name: 'CENSO Ues 1871(1)' would otherwise put 'Ues (1)' in it.
  rest = rest.replace(/\s*\(\d{1,2}\)$/, '').trim();

  // An underscore separates words just as a space does: 'CENSO valverde_1646'.
  // Left in, it glues the year to the word before and hides it.
  rest = rest.replace(/_+/g, ' ').replace(/\s{2,}/g, ' ').trim();

  // Words in brackets are a note about the file, not part of the name:
  // 'ROQUE VALDIVIA OTERO (ANTIGUA)'. They are set aside, and looked at
  // again only for a record type the start did not give:
  // 'MARCOS FABIAN CARBAJO SILES (NUEVA ANOTACION BAUTISMO) 1953'. A bracket
  // holding a year ('(1577-1727)') is left for the year to be read.
  const notes: string[] = [];
  rest = rest
    .replace(/\s*\(([^()]*\p{L}[^()]*)\)/gu, (whole, note: string) => {
      if (/\d{4}/.test(note)) return whole;
      notes.push(note.trim());
      return ' ';
    })
    .replace(/\s{2,}/g, ' ')
    .trim();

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
  // With no type after the prefix, the start of the name is tried as it is.
  const found = (lead && typeAt(rest.slice(lead.length).trim())) || typeAt(rest);
  if (found) {
    recordType = found.type;
    if (found.isTypo) warnings.push('typo_in_type');
    rest = found.rest;
  } else if (rest.includes(',')) {
    // The type may come last, after a comma: 'ADELA MOYANO CORBERA,
    // TRANSCRIPCIÓN ACTA DE NACIMIENTO'. Only when nothing follows it but a
    // year or a page, so that a name is not taken from the middle of a title.
    const comma = rest.lastIndexOf(',');
    const tail = rest.slice(comma + 1).trim();
    const tailLead = p.typePrefix ? (tail.match(p.typePrefix)?.[0] ?? '') : '';
    const last = (tailLead && typeAt(tail.slice(tailLead.length).trim())) || typeAt(tail);
    if (last && /^[\d\s]*$/.test(last.rest)) {
      recordType = last.type;
      if (last.isTypo) warnings.push('typo_in_type');
      rest = `${rest.slice(0, comma)} ${last.rest}`.trim();
    }
  }
  if (recordType === 'unknown') {
    for (const note of notes) {
      const inNote = typeInside(note);
      if (inNote) {
        recordType = inNote.type;
        if (inNote.isTypo) warnings.push('typo_in_type');
        break;
      }
    }
  }
  if (recordType === 'unknown') warnings.push('unrecognised_type');

  // What follows the names after a comma may cite where the record is:
  // '… 1599, SAN ROQUE - VALVERDE LM 1571-1609, F. 73r'. Only once the type
  // is known: a title of no type has commas of its own.
  let citedPlace: string | null = null;
  if (recordType !== 'unknown' && rest.includes(',')) {
    const read = readCitations(rest);
    rest = read.rest;
    citedPlace = read.place;
  }

  // 4. Split off the page suffix: ' 1583 2' → year 1583, page 2.
  //    The page is looked for first because it sits at the end and is the
  //    shorter of the two; searching for the year first could misread
  //    '1596 2'.
  //    A page announced by a word ('1926 PAG 4') is a page whatever precedes it.
  const mPage = rest.match(/\s(\d{1,2})$/);
  const announced = p.pageWord ? rest.match(p.pageWord) : null;
  if (announced?.[1] && announced.index !== undefined) {
    page = Number.parseInt(announced[1], 10);
    rest = rest.slice(0, announced.index).trim();
  } else if (mPage?.[1]) {
    const candidate = Number.parseInt(mPage[1], 10);
    // It is only a page if what precedes it looks like a year; otherwise that
    // stray number is probably part of the name.
    const before = rest.slice(0, mPage.index);
    // Or, with no year in the name, what precedes is the name itself: nobody
    // is called 'FAUSTINA TEJEDOR SILES 1'. Only once the type is known,
    // so that a loose '114-5' is not read as a page.
    // But in a census, a number after the district or the street is theirs:
    // 'CENSO VALVERDE 1827 - CUARTEL 4', '... CALLE DEL HORNO 17'.
    const district =
      PLACE_TYPES.has(recordType) &&
      (/\d{4}\s*[-–—]\s*\p{L}/u.test(before) || (p.streetWord?.test(before) ?? false));
    // A word naming the document does the work of the type:
    // 'TESTAMENTO CLARA ESPINO VILAR 3' is page 3 of a will.
    const described = recordType !== 'unknown' || (p.documentStart?.test(before) ?? false);
    if (
      /\b\d{4}\s*$/.test(before) ||
      (described && !district && /\p{L}\s*$/u.test(before))
    ) {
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
  // What was on each side of the year, for the types that name a place: there
  // the place comes before it and a person, if any, after it.
  let cut: { before: string; after: string } | null = null;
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
        cut = { before: rest.slice(0, span.index), after: rest.slice(span.index + span[0].length) };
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
      cut = { before: rest.slice(0, last.index), after: rest.slice(last.index + last[1].length) };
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

  // 6. What is left is the name (or the two names) -- or, in a census, the
  //    place and perhaps a person after the year.
  let place: string | null = null;
  let people = rest;
  let guessed = false;
  if (PLACE_TYPES.has(recordType)) {
    const read = readPlace(cut ?? { before: rest, after: '' }, cut !== null);
    place = read.place;
    people = read.people;
    guessed = read.guessed;
  } else {
    place = citedPlace;
  }

  let clean = people.replace(/\s{2,}/g, ' ').trim();
  if (recordType === 'unknown') clean = NOTE_FILE.test(fileName) ? '' : withoutDocumentWords(clean);
  let name: string | null = clean || null;
  let secondName: string | null = null;

  if (clean) {
    const split = clean.match(p.joiners);
    // It is only split when the joiner leaves enough text on both sides; that
    // way 'ESPERANZA MARIA LUCRECIA Y BEATRIZ MARIA ELVIRA' is split, but a
    // name beginning with the joiner does not break the reading.
    if (split?.index !== undefined) {
      const left = clean.slice(0, split.index).trim();
      const right = clean.slice(split.index + split[0].length).trim();
      if (left.length >= 3 && right.length >= 3) {
        name = left;
        secondName = right;
      }
    }
    name = withoutHonorific(name);
    secondName = secondName && withoutHonorific(secondName);
  } else if (!place) {
    warnings.push('no_name');
  }

  return {
    recordType,
    name,
    secondName,
    place,
    year,
    endYear,
    page,
    confidence: computeConfidence(recordType, name, place, year, warnings, guessed),
    warnings,
  };
}

/**
 * Reads what follows the names after commas, where the user cites the record:
 * 'PEDRO SOLER Y ANA MIRO 1599, SAN ROQUE - VALVERDE LM 1571-1609, 132 1'.
 *
 * - A register ('LM 1571-1609') and a folio ('F. 73r') are neither names nor
 *   dates: the years of a book are the span it covers, not the record's.
 * - A text right after the year, with no digits, is where the act took place.
 * - A year on its own is the record's: '…, F. 143, 1649'.
 * - Numbers alone are a folio and a page: only the page, at the very end, is
 *   kept, where the page is looked for.
 *
 * Anything else is left as it was, commas included: a name may hold one.
 */
function readCitations(text: string): { rest: string; place: string | null } {
  const p = compiled();
  const [core = '', ...segments] = text.split(',');
  const kept: string[] = [core.trim()];
  let year = '';
  let page = '';
  let place: string | null = null;

  for (const [i, raw] of segments.entries()) {
    let s = raw;
    if (p.bookRef) s = s.replace(p.bookRef, ' ');
    if (p.folioRef) s = s.replace(p.folioRef, ' ');
    s = s.replace(/\s{2,}/g, ' ').replace(/^[\s.–-]+|[\s.–-]+$/g, '').trim();
    const last = i === segments.length - 1;

    if (!s) continue;
    if (/^\d{4}$/.test(s)) {
      year = s;
    } else if (/^\d+(?:\s+\d+)*$/.test(s)) {
      const end = s.match(/\s(\d{1,2})$/);
      if (last && end) page = end[1]!;
    } else if (i === 0 && /\b\d{4}$/.test(core.trim()) && /\p{L}/u.test(s) && !/\d/.test(s)) {
      place = s;
    } else {
      kept.push(s);
    }
  }

  const rest = [kept.join(', '), year, page].filter(Boolean).join(' ');
  return { rest, place };
}

/** Record types that may name a more precise type after them. */
const WRAPPER_TYPES: ReadonlySet<RecordType> = new Set<RecordType>(['record', 'index']);

/**
 * The record type a text starts with, and what follows it, without the
 * connector in between ('NACIMIENTO DE LUIS PEREZ': the 'DE' is not part of
 * the name).
 */
function typeAt(text: string): { type: RecordType; isTypo: boolean; rest: string } | null {
  const p = compiled();
  for (const [pattern, type, isTypo] of p.types) {
    const m = text.match(pattern);
    if (!m) continue;
    let rest = text.slice(m[0].length).trim();
    if (p.typeConnector) rest = rest.replace(p.typeConnector, '').trim();

    // 'PARTIDA BAUTISMO AURELIO MENDIZABAL', 'INDICE MATRIMONIO BRUNO ESPINO': a
    // generic type may name a more precise one right after it. That word is
    // not part of the name. A record ('PARTIDA') becomes the type it names;
    // an index stays an index, of whatever it indexes.
    if (WRAPPER_TYPES.has(type)) {
      const inner = typeAt(rest);
      if (inner && !WRAPPER_TYPES.has(inner.type)) {
        return {
          type: type === 'record' ? inner.type : type,
          isTypo: isTypo || inner.isTypo,
          rest: inner.rest,
        };
      }
    }
    return { type, isTypo, rest };
  }
  return null;
}

/** A record type named anywhere in a note: 'NUEVA ANOTACION BAUTISMO'. */
function typeInside(note: string): { type: RecordType; isTypo: boolean } | null {
  for (const word of note.matchAll(/(?<![\p{L}\p{M}\p{N}])\p{L}/gu)) {
    const found = typeAt(note.slice(word.index));
    if (found) return found;
  }
  return null;
}

/**
 * A name read from a file of no recognised type, without the words that
 * describe the document: 'FIRMA TOMAS BALAGUER' is TOMAS BALAGUER,
 * 'ROQUE VALDIVIA OTERO CITA MOZO' is ROQUE VALDIVIA OTERO.
 *
 * What is left has to look like a name, at least two words of three letters
 * or more. 'Mi pueblo' and 'amparoruanoorduna' do not, and are better
 * offered as nobody than as somebody invented.
 */
function withoutDocumentWords(text: string): string {
  const p = compiled();

  // A publication or a note of the user's: 'GUIA DEL ARCHIVO DE
  // BENIMAR', 'VISITA ARCHIVO VALVERDE'.
  if (p.titleWord?.test(text)) return '';

  // A title written as a sentence is not a name: 'Memorias de una cofradía
  // de pescadores'. In a name every word but the particles starts with a capital;
  // a name written all in capitals or all in small letters says nothing.
  const mixed = text !== text.toUpperCase() && text !== text.toLowerCase();
  if (mixed && /(?:^|\s)\p{Ll}\p{L}{3,}/u.test(text)) return '';

  // Word by word, with the connectors between them: 'EXPEDIENTE DE ENCAUSADO
  // ROQUE VALDIVIA OTERO'.
  let name = text;
  let previous: string;
  do {
    previous = name;
    if (p.documentStart) name = name.replace(p.documentStart, '');
    if (p.typeConnector) name = name.replace(p.typeConnector, '');
    if (p.documentEnd) name = name.replace(p.documentEnd, '');
    if (p.trailingConnector) name = name.replace(p.trailingConnector, '');
    name = name.trim();
  } while (name !== previous);

  return (name.match(/\p{L}{3,}/gu)?.length ?? 0) >= 2 ? name : '';
}

/** A name without the form of address in front of it ('D. FRANCISCO'). */
function withoutHonorific(name: string | null): string | null {
  const re = compiled().honorific;
  return name && re ? name.replace(re, '').trim() || name : name;
}

/**
 * Whether a reading found anything worth confirming. One with no type, no
 * name and no place would sit in the review queue as an empty card, a year at
 * most: 'CASTROVIEJO MARZO 2019 HECHO.docx', 'foto 3 mayo 1962.jpg'. Those
 * documents are left to be described by hand.
 */
export function readsAnything(r: ParsedName): boolean {
  return r.recordType !== 'unknown' || r.name !== null || r.place !== null;
}

/** Punctuation that only separates: never the start or end of a place. */
const EDGES = /^[\s,;:.\-–—()[\]]+|[\s,;:.\-–—()[\]]+$/g;

/**
 * More words than this before the year and it is a description, not a
 * place: 'PADRON DE RIQUEZA DE VALVERDE, CON NOTA DE VECINOS, CASAS,
 * HEREDADES...'. Only words of three letters or more count, so that
 * 'SAN PEDRO DEL ROMERAL' is still a place.
 */
const MAX_PLACE_WORDS = 4;

/**
 * Splits what surrounds the year of a census into the place and the people.
 *
 *   'TORREMOLAR' 1881 'ROQUE VALDIVIA SALCEDO'  → place, then a person
 *   'VALVERDE' 1827 '- CUARTEL 4º'           → place and its district
 *   '' 1841 'ramiro cuellar'               → a person alone
 *
 * What follows the year after a dash belongs to the place, not to a person.
 * A long text before the year is the title of the document: it is neither a
 * place nor people, and is left out rather than offered as either. The file
 * name is still there for whoever reviews it.
 *
 * Three words or more before the year may be a family and its town:
 * 'CENSO ROSALIA QUEVEDO LUNA TORREMOLAR 1893-94'. Then the last word is the
 * town and the rest the person -- unless a particle or a place word says the
 * whole is one place: 'SAN PEDRO DEL ROMERAL', 'BELMONTE OBISPADO CASTROVIEJO'.
 * It is a guess, and says so (`guessed`), so that it is checked by hand.
 * With no year to anchor it, three words or more are a person:
 * 'CENSO MUNICIPAL JULIAN ROBLEDO ESCOBAR'.
 */
function readPlace(
  cut: { before: string; after: string },
  anchored: boolean,
): { place: string | null; people: string; guessed: boolean } {
  const p = compiled();
  let before = cut.before.replace(EDGES, '');
  if (p.trailingConnector) before = before.replace(p.trailingConnector, '').replace(EDGES, '');
  const longWords = before.match(/\p{L}{3,}/gu)?.length ?? 0;
  let place: string | null = before && longWords <= MAX_PLACE_WORDS ? before : null;

  let person = '';
  let guessed = false;
  const words = before.split(/\s+/);
  const plainWords = words.every((w) => /^\p{L}{4,}$/u.test(w));
  if (place && words.length >= 3 && plainWords && !(p.placeWord?.test(before) ?? false)) {
    guessed = true;
    if (anchored) {
      place = words.at(-1)!;
      person = words.slice(0, -1).join(' ');
    } else {
      place = null;
      person = before;
    }
  }

  let people = cut.after.trim();
  // An address after the people is part of the place, not of the last name:
  // 'BENITO URRUTIA PALOMO Y ROSA LEDESMA VIUDA CALLE DEL HORNO 17'.
  let address = '';
  const street = p.streetWord ? people.match(p.streetWord) : null;
  if (street?.index !== undefined) {
    // Where the street word comes last ('25 HIGH STREET'), the address starts
    // at the house number before it.
    const number = people.slice(0, street.index).match(/(?:^|\s)\d+\p{L}?(?:\s+\p{L}+){0,3}\s*$/u);
    const start = number?.index ?? street.index;
    address = people.slice(start).replace(EDGES, '');
    people = people.slice(0, start);
  }
  // A district has a word in it ('CUARTEL 4º', 'SM'); a reference code such
  // as '-n.-2.12-9' has none and is neither a place nor a person.
  if (/^[-–—,;:]/.test(people)) {
    const district = people.replace(EDGES, '');
    if (/\p{L}{2,}/u.test(district)) address = [district, address].filter(Boolean).join(' - ');
    people = '';
  }
  if (address) place = place ? `${place} - ${address}` : address;
  people = people.replace(EDGES, '');
  // A person named after the year is the one the extract is about.
  return { place, people: people || person, guessed: guessed && !people };
}

/**
 * Confidence of the reading. It is what orders the review queue: the user
 * validates the high-confidence ones in bulk and spends their attention on
 * the rest.
 */
function computeConfidence(
  type: RecordType,
  name: string | null,
  place: string | null,
  year: number | null,
  warnings: readonly Warning[],
  guessed = false,
): number {
  let c = 0;
  if (type !== 'unknown') c += 0.45;
  // In a census the place says what the document is about, as the name does
  // elsewhere. 'Ues' is a whole place in three letters. A place of three
  // words or more is less sure ('BELMONTE OBISPADO CASTROVIEJO'), so it counts for
  // less and stays out of the bulk accept.
  if (name && name.length >= 5) c += 0.35;
  else if (place && place.length >= 2) c += (place.match(/\p{L}{3,}/gu)?.length ?? 0) >= 3 ? 0.2 : 0.35;
  if (year !== null) c += 0.2;
  // A family told apart from its town by word order alone is checked by hand.
  if (guessed) c -= 0.15;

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
