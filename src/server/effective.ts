/**
 * What a document is, once the description made by hand is taken into account.
 *
 * The suggestion read from the file name is only a starting point: what the
 * user writes overrides it. Every screen that shows, counts, filters or sorts
 * documents has to apply that rule in the same way, or a correction shows up
 * in one place and not in the next. Hence a single definition.
 *
 * The SQL fragments expect the `suggestion` table joined as `p`.
 */

/** Years outside this range are page numbers or reference codes, not dates. */
const FIRST_YEAR = 1400;

/**
 * What a document can be when it is not a record: a family photograph, a
 * book, a press clipping. Choosing one of these settles the review as «not a
 * record», and the file name stops being read as the people it is about.
 */
export const NON_RECORD_TYPES = [
  'photograph', 'book', 'article', 'press_clipping', 'research', 'letter', 'other_document',
] as const;

export function isNonRecordType(type: unknown): boolean {
  return (NON_RECORD_TYPES as readonly unknown[]).includes(type);
}

export const NON_RECORD_SQL = NON_RECORD_TYPES.map((t) => `'${t}'`).join(', ');

/**
 * What was read from the file name, while it may still be a record. Once
 * dismissed as one, its name is a title and not someone, its type was wrong,
 * and the town in it is not where an act took place.
 */
const read = (column: string, sug: string): string =>
  `CASE WHEN ${sug}.status = 'rejected' THEN NULL ELSE ${sug}.${column} END`;

/**
 * 'unknown' is the indexer saying it could not tell, so it never overrides
 * anything: accepting a suggestion used to copy it into the description.
 */
export function typeSql(des = 'des', sug = 'p'): string {
  return `COALESCE(NULLIF(${des}.record_type, 'unknown'), ${read('record_type', sug)})`;
}

/** Who the document is about. An empty text is a deliberate «no one». */
export function peopleSql(des = 'des', sug = 'p'): string {
  return `COALESCE(${des}.people, ${read('name', sug)})`;
}

/** The second person read from the name, while nobody was written by hand. */
export function secondPersonSql(des = 'des', sug = 'p'): string {
  return `CASE WHEN ${des}.people IS NULL THEN ${read('name_2', sug)} END`;
}

export function placeSql(des = 'des', sug = 'p'): string {
  return `COALESCE(${des}.place, ${read('place', sug)})`;
}

const CAMERA_NAME = /^(img|dsc|dscn|dcim|pxl|mvimg|sam|wp|vid|photo|foto|scan|escaneo|image|imagen|screenshot|captura)?[\s_\-]*[\d\s_\-.()]*$/i;

/**
 * A title made of the file name, for a document that is not a record: «Historia
 * de la parroquia.pdf» is what the book is called. A name a camera or a scanner
 * gave (IMG_2034, DSC00123, 20190512_123456) says nothing, and gives none.
 */
export function titleFromFileName(name: string): string | null {
  const stem = name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\p{L}{3}/u.test(stem) || CAMERA_NAME.test(stem)) return null;
  return stem;
}

/**
 * The year is taken from the start of the date ('1802-05-14') or from its end
 * ('14/05/1802', 'c. 1802'). A date with neither leaves the suggested year.
 */
export function yearSql(des = 'des'): string {
  return `COALESCE(
    CASE
      WHEN ${des}.date GLOB '[0-9][0-9][0-9][0-9]*' THEN CAST(substr(${des}.date, 1, 4) AS INTEGER)
      WHEN ${des}.date GLOB '*[0-9][0-9][0-9][0-9]' THEN CAST(substr(${des}.date, -4) AS INTEGER)
    END, p.year)`;
}

/**
 * The end of the period: the one written by hand, or else the one read from a
 * span in the file name ('1851-1898') -- but only while no date was written by
 * hand, since a corrected start date no longer belongs to that span.
 */
export function endDateSql(des = 'des'): string {
  return `COALESCE(${des}.end_date, CASE WHEN ${des}.date IS NULL THEN CAST(p.end_year AS TEXT) END)`;
}

/** True or false, never NULL, so that it can be negated. */
export function plausibleYearSql(des = 'des'): string {
  return `COALESCE(${yearSql(des)} BETWEEN ${FIRST_YEAR} AND ${new Date().getFullYear()}, 0)`;
}

/**
 * A year read from the file name, as a date to be exported: empty when it
 * cannot be one, since outside Regesta nothing says that it is doubtful.
 */
export function readDateSql(column: 'year' | 'end_year', sug = 'p'): string {
  return `CASE WHEN ${sug}.${column} BETWEEN ${FIRST_YEAR} AND ${new Date().getFullYear()}
               THEN CAST(${sug}.${column} AS TEXT) END`;
}

export function isPlausibleYear(year: number | null): boolean {
  return year !== null && year >= FIRST_YEAR && year <= new Date().getFullYear();
}

export interface Described {
  record_type?: string | null;
  people?: string | null;
  date?: string | null;
}

/**
 * The reading warnings that still apply. One about a field the user has since
 * filled in is no longer true. Takes and returns the JSON stored in the
 * database.
 */
export function openWarnings(warnings: string | null, described: Described): string | null {
  if (!warnings) return warnings;

  const typed = Boolean(described.record_type) && described.record_type !== 'unknown';
  // '' is a deliberate "no one", which settles the warning too.
  const named = described.people !== null && described.people !== undefined;
  const match = /^(\d{4})|(\d{4})$/.exec(described.date ?? '');
  const dated = match !== null && isPlausibleYear(Number(match[1] ?? match[2]));

  const settled: Record<string, boolean> = {
    unrecognised_type: typed,
    typo_in_type: typed,
    no_name: named,
    no_year: dated,
    year_out_of_range: dated,
  };

  return JSON.stringify((JSON.parse(warnings) as string[]).filter((w) => !settled[w]));
}
