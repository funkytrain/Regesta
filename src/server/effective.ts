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
 * 'unknown' is the indexer saying it could not tell, so it never overrides
 * anything: accepting a suggestion used to copy it into the description.
 */
export function typeSql(des = 'des'): string {
  return `COALESCE(NULLIF(${des}.record_type, 'unknown'), p.record_type)`;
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

/** True or false, never NULL, so that it can be negated. */
export function plausibleYearSql(des = 'des'): string {
  return `COALESCE(${yearSql(des)} BETWEEN ${FIRST_YEAR} AND ${new Date().getFullYear()}, 0)`;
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
  const named = Boolean(described.people);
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
