/**
 * Archive profile: the vocabulary of one particular archive.
 *
 * The parser knows how to split a file name into fields, find the year, tell
 * a page number from a date and weigh how reliable the reading is. What it
 * cannot know is the vocabulary: that a baptism is written BAUTISMO, that
 * BAUUTISMO is a typo for it, or that in 17th-century Spanish registers PH
 * and F are the same letter.
 *
 * That vocabulary lives here, in a JSON file, so that an archive in another
 * language or with another naming convention is supported by writing a
 * profile rather than by changing this code.
 *
 * The profile shipped as the default, `es-parish`, describes Spanish parish
 * registers and is the best tested of them: it has been in daily use against
 * an archive of some 6,500 documents. It doubles as the worked example for
 * anyone writing their own.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Canonical record types. A profile maps its own spellings onto these. */
export const RECORD_TYPES = [
  'baptism',
  'birth',
  'marriage',
  'marriage_licence',
  'burial',
  'confirmation',
  'nuptial_blessing',
  'census',
  'index',
  'record',
  'unknown',
] as const;

export type RecordType = (typeof RECORD_TYPES)[number];

/**
 * Record types whose file name says where before it says who.
 *
 * A census covers a whole town, so what follows the type is the place:
 * 'CENSO VALVERDE 1827 - CUARTEL 4º', 'PADRON VALVERDE 1841'. Read as a
 * person, 'VALVERDE' ends up among the people. A person may still come
 * after the year, when the file is the extract for one household:
 * 'CENSO TORREMOLAR 1881 ROQUE VALDIVIA SALCEDO'.
 *
 * Not the index: 'INDICE MATRIMONIO BRUNO ESPINO Y LEONOR CABAÑAS' names
 * the people it indexes. This is about the canonical types, not about any
 * language, so it is the same for every profile.
 */
export const PLACE_TYPES: ReadonlySet<RecordType> = new Set<RecordType>(['census']);

/** One spelling rule of the match key, with the reason it exists. */
export interface SpellingRule {
  /** Pattern, as a JavaScript regular expression source. */
  from: string;
  /** What it is replaced with. */
  to: string;
  /**
   * Why the rule exists, with an example. Not decorative: it is what lets
   * someone in another country write their own profile by analogy rather
   * than blindly.
   */
  why?: string;
  /** Applied to the whole key rather than word by word. Default: true. */
  global?: boolean;
}

export interface ArchiveProfile {
  id: string;
  name: string;
  /** Language of the vocabulary, as an ISO 639-1 code. Informative. */
  language?: string;
  /**
   * True only for a profile that has been used against a real archive. The
   * rest are worked examples, and the settings screen says so.
   */
  tested?: boolean;
  /**
   * Shape of the file name, for documentation. The parser does not read this
   * literally: it looks for the record type at the start, the year as the
   * last group of four digits, and the page as a trailing short number.
   */
  filenamePattern?: string;
  yearRange: { min: number; max: number | 'current' };
  /**
   * Spellings of each record type. `match` holds the correct ones and
   * `typos` the misspellings seen in practice, which are accepted but
   * flagged, because correcting thousands of files to please a parser would
   * be working for the machine.
   */
  recordTypes: Partial<Record<RecordType, { match: string[]; typos?: string[] }>>;
  /** Words joining the two people of a marriage ('Y', 'AND', 'E'). */
  joiners: string[];
  /**
   * Words that may stand between two surnames of one person ('Y', 'I'). A
   * search for people ignores them, so a name is found with or without.
   */
  surnameConnectors?: string[];
  /**
   * Words that may come before the record type without changing it: the
   * 'CERTIFICADO' of 'CERTIFICADO DEFUNCION JUAN PEREZ', the 'ACTA DE' of
   * 'ACTA DE NACIMIENTO DE ...'. They are set aside only when a record type
   * follows them.
   */
  typePrefixes?: string[];
  /** Words between the record type and the name ('NACIMIENTO DE LUIS ...'). */
  typeConnectors?: string[];
  /**
   * Forms of address in front of a name: the 'D.' of 'DEFUNCIÓN DE D.
   * DAMIAN FUSTER'. They are a courtesy, not part of the name.
   */
  honorifics?: string[];
  /**
   * Words that describe a document and are never part of a person's name:
   * 'FIRMA TOMAS BALAGUER', 'SOBRESEIMIENTO EXPEDIENTE ROQUE VALDIVIA'. They
   * are taken off the ends of a name read from a file whose record type is
   * not recognised. Keep it to words nobody is called: a surname here would
   * be cut off a real name.
   */
  documentWords?: string[];
  /**
   * Words that start a street address. In a census, what follows one is the
   * address, number included, and not a person or a page:
   * 'PADRON TORREMOLAR 1846 BENITO URRUTIA CALLE DEL HORNO 17'.
   */
  streetWords?: string[];
  /** Words that announce a page number at the end: 'CITA MOZO 1926 PAG 4'. */
  pageWords?: string[];
  /**
   * Words that cite the register a record is in, before its number or the
   * years it covers: 'LM' in 'MATRIMONIO … 1692, LM 1681-1702'. Those years
   * are the book's, not the record's.
   */
  bookWords?: string[];
  /** Words that cite a folio, before its number: 'F.' in '…, F. 73r'. */
  folioWords?: string[];
  /**
   * Words after which a folder or a file names the place of the record:
   * 'PARROQUIA DE', 'REGISTRO CIVIL DE', 'EN'. A known place right after one
   * is linked with certainty.
   */
  placeMarkers?: string[];
  /**
   * Words of archives and visits to them: 'ARCHIVO', 'DIOCESANO'. A place
   * after one is where the archive is, not what the document is about.
   */
  archiveWords?: string[];
  /**
   * Words of areas larger than a town: 'PROVINCIA', 'COMARCA'. A folder
   * holding one names a province, though it carries the name of its capital.
   */
  regionWords?: string[];
  /**
   * Words that only name places: 'OBISPADO', 'PARISH'. In a census, a text
   * before the year holding one is all place, and no person is split off it:
   * 'CENSO BELMONTE OBISPADO CASTROVIEJO 1769'.
   */
  placeWords?: string[];
  /**
   * Words of publications and of the user's own notes: 'CATÁLOGO', 'GUIA',
   * 'NOTA', 'VISITA'. A file of no recognised type with one of them anywhere
   * in its name is about no one: 'GUIA ARCHIVO HISTORICO MUNICIPAL PEÑALBA'.
   * Unlike `documentWords`, what is left is not a name either.
   */
  titleWords?: string[];
  /** Prefixes the user adds to flag a file for review. */
  userMarks: string[];
  /** Patterns of names that are not records at all. */
  notRecords: string[];
  /** Roles a person can hold in an entry, most frequent first. */
  roles: string[];
  /** Spelling equivalences folded into the match key. */
  matchKeyRules: SpellingRule[];
}

/** Profile currently loaded. */
let current: ArchiveProfile | null = null;

/**
 * Counts every change of profile. What was worked out from the vocabulary
 * (the index of the tree, by match key) is only good for the profile it was
 * worked out with, and remembers this number to know when it is not.
 */
let epoch = 0;
export function profileEpoch(): number {
  return epoch;
}

/**
 * Validates a profile read from disk.
 *
 * It fails at load time and says what is wrong, rather than failing on file
 * 900 of an indexing run: a bad profile must be a clear error, not silently
 * degraded behaviour.
 */
export function validateProfile(raw: unknown, source: string): ArchiveProfile {
  const fail = (what: string): never => {
    throw new Error(`Invalid archive profile (${source}): ${what}`);
  };

  if (typeof raw !== 'object' || raw === null) fail('it is not an object');
  const p = raw as Record<string, unknown>;

  if (typeof p.id !== 'string' || !p.id.trim()) fail('missing "id"');
  if (typeof p.name !== 'string' || !p.name.trim()) fail('missing "name"');

  const range = p.yearRange as { min?: unknown; max?: unknown } | undefined;
  if (!range || typeof range.min !== 'number') fail('"yearRange.min" must be a number');
  if (range!.max !== 'current' && typeof range!.max !== 'number') {
    fail('"yearRange.max" must be a number or "current"');
  }

  if (typeof p.recordTypes !== 'object' || p.recordTypes === null) {
    fail('missing "recordTypes"');
  }
  for (const [key, value] of Object.entries(p.recordTypes as object)) {
    // A detected profile names its types `unknown_*` until a person maps
    // them: the machine can see that a word repeats, not what it means.
    // Those are accepted so the draft can be tried out, and they simply
    // read as `unknown` until renamed.
    if (!(RECORD_TYPES as readonly string[]).includes(key) && !key.startsWith('unknown_')) {
      fail(`unknown record type "${key}". Valid ones: ${RECORD_TYPES.join(', ')}`);
    }
    const v = value as { match?: unknown };
    if (!Array.isArray(v?.match) || v.match.length === 0) {
      fail(`record type "${key}" has no "match" spellings`);
    }
  }

  for (const field of ['joiners', 'userMarks', 'notRecords', 'roles'] as const) {
    if (!Array.isArray(p[field])) fail(`"${field}" must be a list`);
  }
  for (const field of [
    'surnameConnectors',
    'typePrefixes',
    'typeConnectors',
    'honorifics',
    'documentWords',
    'streetWords',
    'pageWords',
    'bookWords',
    'folioWords',
    'placeMarkers',
    'archiveWords',
    'regionWords',
    'placeWords',
    'titleWords',
  ] as const) {
    if (p[field] !== undefined && !Array.isArray(p[field])) fail(`"${field}" must be a list`);
  }

  if (!Array.isArray(p.matchKeyRules)) fail('"matchKeyRules" must be a list');
  for (const [i, rule] of (p.matchKeyRules as SpellingRule[]).entries()) {
    if (typeof rule?.from !== 'string' || typeof rule?.to !== 'string') {
      fail(`rule ${i + 1} of "matchKeyRules" needs "from" and "to"`);
    }
    try {
      new RegExp(rule.from);
    } catch {
      fail(`rule ${i + 1} of "matchKeyRules": "${rule.from}" is not a valid expression`);
    }
  }

  // Every pattern is compiled up front, so a malformed one is reported here
  // and not halfway through an indexing run.
  for (const [i, pattern] of (p.notRecords as string[]).entries()) {
    try {
      new RegExp(pattern, 'i');
    } catch {
      fail(`entry ${i + 1} of "notRecords": "${pattern}" is not a valid expression`);
    }
  }

  return raw as ArchiveProfile;
}

/** Reads and validates a profile from a path. */
export function loadProfileFrom(path: string): ArchiveProfile {
  if (!existsSync(path)) {
    throw new Error(`Archive profile not found: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Archive profile ${path} is not valid JSON: ${String(e)}`);
  }
  return validateProfile(parsed, path);
}

/**
 * Directory holding the bundled profiles. It sits beside the built code, so
 * it works the same from source and from the container.
 */
export function profilesDir(): string {
  for (const candidate of [
    join(HERE, '..', '..', 'profiles'),
    join(HERE, '..', 'profiles'),
    join(process.cwd(), 'profiles'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return join(process.cwd(), 'profiles');
}

/**
 * The active profile.
 *
 * REGESTA_PROFILE takes either the id of a bundled profile
 * ('es-parish') or the path to a file of your own.
 */
export function profile(): ArchiveProfile {
  if (current) return current;

  const wanted = process.env.REGESTA_PROFILE ?? 'es-parish';
  const path = isAbsolute(wanted) || wanted.includes('/') || wanted.includes('\\')
    ? wanted
    : join(profilesDir(), `${wanted}.json`);

  current = loadProfileFrom(path);
  return current;
}

/** Replaces the active profile. Used by the tests and by profile detection. */
export function setProfile(p: ArchiveProfile | null): void {
  current = p;
  epoch++;
}

/**
 * Runs something as if another profile were the active one, and puts the
 * active one back. For looking at what a profile would do without choosing
 * it: nothing worked out meanwhile outlives the call, so it does not count as
 * a change of profile.
 */
export function withProfile<T>(p: ArchiveProfile, fn: () => T): T {
  const before = current;
  current = p;
  try {
    return fn();
  } finally {
    current = before;
  }
}

/* ---------- Derived forms, compiled once ---------- */

interface Compiled {
  types: ReadonlyArray<readonly [RegExp, RecordType, boolean]>;
  userMarks: RegExp;
  joiners: RegExp;
  /** Null when the profile declares none. */
  typePrefix: RegExp | null;
  typeConnector: RegExp | null;
  /** A connector left dangling before the year ('Padrón de Gradas de 1761'). */
  trailingConnector: RegExp | null;
  /** A form of address at the start of a name ('D. FRANCISCO'). */
  honorific: RegExp | null;
  /** Document words at the start, and at the end, of a name. */
  documentStart: RegExp | null;
  documentEnd: RegExp | null;
  /** Where a street address begins. */
  streetWord: RegExp | null;
  /** A page number announced by a word, at the end ('PAG 6'). */
  pageWord: RegExp | null;
  /** A register cited with its number or its years ('LM 1681-1702'). */
  bookRef: RegExp | null;
  /** A folio cited with its number ('F. 73r'). */
  folioRef: RegExp | null;
  /** A word that only names a place, anywhere. */
  placeWord: RegExp | null;
  /** A word of a publication or a note, anywhere ('CATÁLOGO'). */
  titleWord: RegExp | null;
  notRecords: RegExp[];
  rules: ReadonlyArray<readonly [RegExp, string]>;
  yearMin: number;
  yearMax: number;
}

const compiledCache = new WeakMap<ArchiveProfile, Compiled>();

/** Escapes a literal so it can go inside a regular expression. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turns the profile into the patterns the parser uses.
 *
 * Longer spellings are tried first, so that 'MARRIAGE LICENCE' is not
 * swallowed by 'MARRIAGE'.
 */
export function compiled(p: ArchiveProfile = profile()): Compiled {
  const cached = compiledCache.get(p);
  if (cached) return cached;

  const types: Array<readonly [RegExp, RecordType, boolean]> = [];
  const entries: Array<[RecordType, string, boolean]> = [];

  for (const [type, spec] of Object.entries(p.recordTypes)) {
    for (const spelling of spec!.match) entries.push([type as RecordType, spelling, false]);
    for (const spelling of spec!.typos ?? []) entries.push([type as RecordType, spelling, true]);
  }
  entries.sort((a, b) => b[1].length - a[1].length);

  for (const [type, spelling, isTypo] of entries) {
    // Internal whitespace is allowed to vary: 'EXPEDIENTE  MATRIMONIAL' with
    // two spaces is the same spelling.
    const body = escapeRe(spelling).replace(/\\?\s+/g, '\\s+');
    // Not `\b`: it only knows ASCII letters, so it sees no end of word after
    // 'DEFUNCIÓ' and one in the middle of 'ACTAÚ'.
    types.push([new RegExp(`^${body}(?![\\p{L}\\p{M}\\p{N}_])`, 'iu'), type, isTypo]);
  }

  const marks = p.userMarks.map(escapeRe).join('|');
  const joiners = p.joiners.map(escapeRe).join('|');

  // Longest first, as with the types: 'ACTA DE' before 'ACTA'. A prefix can
  // be followed by another ('SOLICITUD CERTIFICADO NACIMIENTO').
  const phrase = (list: string[] | undefined): string =>
    [...(list ?? [])]
      .sort((a, b) => b.length - a.length)
      .map((w) => escapeRe(w).replace(/\\?\s+/g, '\\s+'))
      .join('|');
  const prefixes = phrase(p.typePrefixes);
  const connectors = phrase(p.typeConnectors);
  const honorifics = phrase(p.honorifics);
  const documentWords = phrase(p.documentWords);
  const streetWords = phrase(p.streetWords);
  const pageWords = phrase(p.pageWords);
  const bookWords = phrase(p.bookWords);
  const folioWords = phrase(p.folioWords);
  const placeWords = phrase(p.placeWords);
  const titleWords = phrase(p.titleWords);
  const end = '(?![\\p{L}\\p{M}\\p{N}_])';

  const result: Compiled = {
    // A connector may follow: 'CERTIFICADO LITERAL DE DEFUNCIÓN'.
    typePrefix: prefixes
      ? new RegExp(
          `^(?:(?:${prefixes})${end}\\s*)+${connectors ? `(?:(?:${connectors})\\s+)?` : ''}`,
          'iu',
        )
      : null,
    // Not before 'LA', 'LOS'...: 'DE LA FLOR' is a surname, not a connector.
    typeConnector: connectors
      ? new RegExp(`^(?:${connectors})\\s+(?!(?:LA|LAS|LOS|EL)\\s)`, 'iu')
      : null,
    trailingConnector: connectors ? new RegExp(`\\s+(?:${connectors})$`, 'iu') : null,
    // 'D.' ends in a dot, so the end of the word is the space that follows.
    honorific: honorifics ? new RegExp(`^(?:${honorifics})\\s+`, 'iu') : null,
    documentStart: documentWords ? new RegExp(`^(?:(?:${documentWords})\\s+)+`, 'iu') : null,
    documentEnd: documentWords ? new RegExp(`(?:\\s+(?:${documentWords}))+$`, 'iu') : null,
    streetWord: streetWords ? new RegExp(`(?:^|\\s)(?:${streetWords})(?=\\s|$)`, 'iu') : null,
    pageWord: pageWords ? new RegExp(`\\s(?:${pageWords})\\s*(\\d{1,4})$`, 'iu') : null,
    bookRef: bookWords
      ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${bookWords})\\s*\\d{1,4}(?:\\s*[-–]\\s*\\d{1,4})?(?![\\p{N}])`, 'giu')
      : null,
    folioRef: folioWords
      ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${folioWords})\\s*\\d{1,4}\\s*[rv]?(?![\\p{L}\\p{N}])`, 'giu')
      : null,
    placeWord: placeWords ? new RegExp(`(?:^|\\s)(?:${placeWords})(?=\\s|$)`, 'iu') : null,
    titleWord: titleWords
      ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${titleWords})(?![\\p{L}\\p{M}\\p{N}])`, 'iu')
      : null,
    types,
    userMarks: new RegExp(`^(${marks || '(?!)'})\\s+`, 'i'),
    joiners: new RegExp(`\\s+(?:${joiners || '(?!)'})\\s+`, 'i'),
    notRecords: p.notRecords.map((r) => new RegExp(r, 'i')),
    rules: p.matchKeyRules.map(
      (r) => [new RegExp(r.from, r.global === false ? '' : 'g'), r.to] as const,
    ),
    yearMin: p.yearRange.min,
    yearMax: p.yearRange.max === 'current' ? new Date().getFullYear() : p.yearRange.max,
  };

  compiledCache.set(p, result);
  return result;
}
