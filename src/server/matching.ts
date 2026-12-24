/**
 * Gramps candidates for what the indexer read from the file name.
 *
 * The file name gives a person and a year; the tree gives people with dated
 * events. Crossing the two by match key yields a handful of candidates, and
 * it is the year that decides between them: within one lineage the same names
 * recur for generations, and without the date there is no way to tell which
 * namesake a baptism of 1625 refers to.
 *
 * None of this decides for the user: it produces proposals with their degree
 * of certainty, to be confirmed or dismissed in the review queue.
 */

import { EVENT, type GrampsReader } from './gramps.js';
import { matchKey } from '../indexer/filename-parser.js';

/** Years of tolerance between the document date and the tree event date. */
export const YEAR_TOLERANCE = 2;

/** More namesakes than this, and a record with no date proposes nobody. */
export const MAX_UNDATED_NAMESAKES = 5;

/**
 * Gramps event types admissible for each record type.
 *
 * This narrows the matching: a baptism of 1780 must not be paired with the
 * death of a namesake in the same year. Types not listed narrow nothing,
 * because offering a reviewable candidate beats offering none.
 */
export const EVENTS_BY_RECORD_TYPE: Record<string, number[]> = {
  baptism: [EVENT.BAPTISM, EVENT.CHRISTENING, EVENT.ADULT_CHRISTENING, EVENT.BIRTH],
  birth: [EVENT.BIRTH, EVENT.BAPTISM, EVENT.CHRISTENING],
  burial: [EVENT.DEATH, EVENT.BURIAL, EVENT.CREMATION, EVENT.CAUSE_OF_DEATH, EVENT.STILLBIRTH],
  marriage: [
    EVENT.MARRIAGE, EVENT.ALTERNATE_MARRIAGE, EVENT.MARRIAGE_CONTRACT,
    EVENT.MARRIAGE_SETTLEMENT, EVENT.MARRIAGE_BANNS, EVENT.MARRIAGE_LICENCE,
  ],
  marriage_licence: [
    EVENT.MARRIAGE, EVENT.ALTERNATE_MARRIAGE, EVENT.MARRIAGE_CONTRACT,
    EVENT.MARRIAGE_LICENCE, EVENT.MARRIAGE_SETTLEMENT, EVENT.MARRIAGE_BANNS,
  ],
  nuptial_blessing: [EVENT.MARRIAGE, EVENT.ALTERNATE_MARRIAGE],
  confirmation: [EVENT.CONFIRMATION, EVENT.FIRST_COMMUNION],
};

/** Role proposed for the subject, according to the record type. */
const ROLE_BY_RECORD_TYPE: Record<string, string> = {
  baptism: 'subject',
  birth: 'subject',
  burial: 'deceased',
  marriage: 'spouse',
  marriage_licence: 'spouse',
  nuptial_blessing: 'spouse',
  confirmation: 'other',
};

export type Certainty = 'certain' | 'probable' | 'uncertain';

/** A sentence, and what goes in its gaps. */
export type Why = [sentence: string, ...parts: Array<string | number | { event: string } | { why: Why }>];

function explain([sentence, ...parts]: Why): string {
  return sentence.replace(/\{(\d)\}/g, (_, i) => {
    const x = parts[Number(i)]!;
    if (typeof x !== 'object') return String(x);
    return 'event' in x ? x.event.toLowerCase() : explain(x.why);
  });
}

export interface Candidate {
  gramps_id: string;
  name: string;
  event: string;
  event_type: string;
  year: number;
  /** Difference in years from the document date. */
  offset: number;
  certainty: Certainty;
  /** Why it is proposed: shown to the user so they can judge it. */
  reason: string;
  /** The same, for the interface to say in its language. */
  why: Why;
}

interface Event {
  gramps_id: string;
  person: string;
  type: string;
  type_code: number;
  event_id: string;
  year: number;
}

/**
 * Index from name to events, built once per copy of the tree.
 *
 * Walking thirteen thousand events on every query would be absurd: they are
 * grouped by match key, which is exactly how they will be looked up.
 */
export class MatchIndex {
  private byKey = new Map<string, Event[]>();
  /** Who has each word in their name, for subset matching. */
  private byWord = new Map<string, Set<string>>();
  /** Words in the name of each person in the tree. */
  private wordsOf = new Map<string, Set<string>>();
  private eventsOfPerson = new Map<string, Event[]>();
  /** People with that name and nothing dated, whom no year can rule out. */
  private undatedByKey = new Map<string, Set<string>>();
  /** Names as the tree writes them, for those with nothing dated. */
  private undatedNames = new Map<string, string>();

  constructor(gramps: GrampsReader) {
    const events = gramps.eventsWithPerson();
    for (const e of events) {
      if (!e.year) continue; // with no date it disambiguates nothing
      const key = matchKey(e.person);
      if (!key) continue;

      const event: Event = {
        gramps_id: e.person_id,
        person: e.person,
        type: e.type,
        type_code: e.type_code,
        event_id: e.event_id,
        year: e.year,
      };

      let list = this.byKey.get(key);
      if (!list) this.byKey.set(key, (list = []));
      list.push(event);

      let theirs = this.eventsOfPerson.get(e.person_id);
      if (!theirs) this.eventsOfPerson.set(e.person_id, (theirs = []));
      theirs.push(event);

      if (!this.wordsOf.has(e.person_id)) {
        const words = new Set(key.split(/\s+/).filter(Boolean));
        this.wordsOf.set(e.person_id, words);
        for (const w of words) {
          let who = this.byWord.get(w);
          if (!who) this.byWord.set(w, (who = new Set()));
          who.add(e.person_id);
        }
      }
    }

    // Only once every dated event is in is it known who has none.
    for (const e of events) this.noteUndated(e.person_id, e.person);
    for (const p of gramps.people?.() ?? []) this.noteUndated(p.gramps_id, p.name, p.short);
  }

  /**
   * Notes down whoever has no dated event at all. They are only found by their
   * whole name, so the one with the first surname alone is noted too: documents
   * leave the second out.
   */
  private noteUndated(id: string, name: string, short?: string): void {
    if (this.eventsOfPerson.has(id)) return;
    for (const key of [matchKey(name), matchKey(short ?? '')]) {
      if (!key) continue;
      this.undatedNames.set(id, name);
      let who = this.undatedByKey.get(key);
      if (!who) this.undatedByKey.set(key, (who = new Set()));
      who.add(id);
    }
  }

  get names(): number {
    return this.byKey.size;
  }

  /** Events of those bearing this name, unfiltered by date or record type. */
  private eventsFor(name: string): Event[] {
    return this.byKey.get(matchKey(name)) ?? [];
  }

  /**
   * Events of those whose name contains every word searched for.
   *
   * Documents abbreviate and the tree does not: 'Margarita Vidal' in a
   * register is 'Margarita Vidal Terrades' in Gramps, and 'Antonio Almenar
   * Belda' is 'Antonio Joseph Almenar Belda'. Requiring *all* the words
   * from the document avoids the easy, wrong match: 'Josefa Soto Mora' does
   * not reach 'Josepha Mora Arrieta', because 'Soto' does not appear.
   */
  private bySubset(name: string): Event[] {
    const words = matchKey(name).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];

    // Start from the least common word: this narrows the walk to a handful of
    // candidates instead of the whole tree.
    let rarest = words[0]!;
    for (const w of words) {
      if ((this.byWord.get(w)?.size ?? Infinity) < (this.byWord.get(rarest)?.size ?? Infinity)) {
        rarest = w;
      }
    }

    const out: Event[] = [];
    for (const id of this.byWord.get(rarest) ?? []) {
      const theirs = this.wordsOf.get(id);
      if (!theirs || !words.every((w) => theirs.has(w))) continue;
      out.push(...(this.eventsOfPerson.get(id) ?? []));
    }
    return out;
  }

  /**
   * The one person in the tree with this name when the tree dates nothing
   * about them: no year can confirm or rule them out, but if nobody else
   * bears the name, it is still worth proposing. Never certain.
   */
  private onlyUndated(name: string): Candidate[] {
    const who = this.undatedByKey.get(matchKey(name));
    if (!who || who.size !== 1) return [];
    const id = [...who][0]!;
    const why: Why = ['the only one in the tree with that name, but the tree gives them no dates to check against'];
    return [
      {
        gramps_id: id,
        name: this.undatedNames.get(id) ?? name,
        event: '',
        event_type: '',
        year: 0,
        offset: 0,
        certainty: 'probable',
        reason: explain(why),
        why,
      },
    ];
  }

  /**
   * Candidates for a record that gives no date.
   *
   * Without a year nothing tells namesakes apart, so what is offered is
   * deliberately modest: never certain, and only for record types the tree
   * has events for. The one person with that name, with the kind of event the
   * record is about, is probable; any other reading -- several namesakes, or a
   * name found only within a longer one -- is left uncertain for a person to
   * choose. Too many namesakes say nothing useful, so none are offered.
   */
  forUndated(name: string, recordType?: string | null): Candidate[] {
    const codes = recordType ? EVENTS_BY_RECORD_TYPE[recordType] : undefined;
    if (!codes) return [];

    const ids = new Set<string>();
    for (const e of this.eventsFor(name)) ids.add(e.gramps_id);
    for (const id of this.undatedByKey.get(matchKey(name)) ?? []) ids.add(id);
    let byParts = false;
    if (ids.size === 0) {
      byParts = true;
      for (const e of this.bySubset(name)) ids.add(e.gramps_id);
    }
    if (ids.size === 0) return [];

    // The event the record is about, earliest first: it is what the screen
    // shows beside the name, so the person can see whom is being proposed.
    const fitting = (id: string): Event[] =>
      (this.eventsOfPerson.get(id) ?? [])
        .filter((e) => codes.includes(e.type_code))
        .sort((a, b) => a.year - b.year);
    // Whoever has the kind of event the record is about comes before a
    // namesake who has none; if nobody does, all are kept.
    const typed = [...ids].filter((id) => fitting(id).length > 0);
    const pool = typed.length > 0 ? typed : [...ids];
    if (pool.length > MAX_UNDATED_NAMESAKES) return [];

    const sole = pool.length === 1 && !byParts;
    return pool
      .map((id): Candidate => {
        const best = fitting(id)[0];
        const person = this.eventsOfPerson.get(id)?.[0]?.person ?? this.undatedNames.get(id) ?? name;
        const why: Why = sole
          ? ['the only one in the tree with that name, and the document gives no date to check it against']
          : byParts && pool.length === 1
            ? ['the tree has them as "{0}", and the document gives no date to check it against', person]
            : ['{0} people in the tree with that name, and the document gives no date to tell them apart', pool.length];
        return {
          gramps_id: id,
          name: person,
          event: best?.event_id ?? '',
          event_type: best?.type ?? '',
          year: best?.year ?? 0,
          offset: 0,
          certainty: sole ? 'probable' : 'uncertain',
          reason: explain(why),
          why,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Events of a person in the tree, by their identifier. */
  eventsByGrampsId(grampsId: string): Event[] {
    return this.eventsOfPerson.get(grampsId) ?? [];
  }

  /**
   * Candidates for a person named in a document of a given year.
   *
   * Returns the list ordered from best to worst. Where there are namesakes,
   * the year is the only thing separating them, so anyone without a nearby
   * event is left out: proposing nothing beats proposing the wrong sibling.
   */
  for(name: string, year: number, recordType?: string | null): Candidate[] {
    // The full name takes precedence. Only when nobody is named exactly that
    // are longer names searched within: otherwise someone with an extra
    // middle name would compete with someone who matches to the letter.
    let all = this.eventsFor(name);
    let byParts = false;
    if (all.length === 0) {
      all = this.bySubset(name);
      byParts = true;
    }
    if (all.length === 0) return this.onlyUndated(name);

    const codes = recordType ? EVENTS_BY_RECORD_TYPE[recordType] : undefined;
    const ofType = codes ? all.filter((e) => codes.includes(e.type_code)) : [];
    // If the record type narrows nothing, or nobody fits the type, all events
    // are matched: a date that fits still counts even when the type is not
    // recorded.
    const base = ofType.length > 0 ? ofType : all;

    // Whether what the tree dates is the kind of fact this record is about. A
    // baptism and the death of a namesake in the same year coincide, but one
    // says nothing about the other.
    const fits = ofType.length > 0;

    const inRange = base.filter((e) => Math.abs(e.year - year) <= YEAR_TOLERANCE);
    if (inRange.length === 0) return [];

    // A candidate is a person, not an event: if someone has a birth and a
    // baptism in the same year, the one closest to the target date wins.
    const bestPerPerson = new Map<string, Event>();
    for (const e of inRange) {
      const previous = bestPerPerson.get(e.gramps_id);
      if (!previous || Math.abs(e.year - year) < Math.abs(previous.year - year)) {
        bestPerPerson.set(e.gramps_id, e);
      }
    }

    const namesakes = new Set(all.map((e) => e.gramps_id)).size;
    const undated = this.undatedByKey.get(matchKey(name))?.size ?? 0;
    const sole = bestPerPerson.size === 1;

    const candidates: Candidate[] = [];
    for (const e of bestPerPerson.values()) {
      const offset = Math.abs(e.year - year);
      const exact = offset === 0;

      let certainty: Certainty;
      const event = { event: e.type };
      let why: Why;
      if (byParts) {
        // The tree calls them something else -- a middle name, a surname the
        // document omits -- so however well the date fits, this is for a
        // person to confirm, not the machine.
        certainty = sole ? 'probable' : 'uncertain';
        why = sole
          ? ['the tree has them as "{0}", and their {1} is dated {2}', e.person, event, e.year]
          : ['{0} people in the tree contain that name', bestPerPerson.size];
      } else if (sole && exact && !fits) {
        certainty = 'probable';
        why = ['the only one with that name and a date near {0}, but what the tree dates is their {1}', year, event];
      } else if (sole && exact && undated > 0) {
        // Any of them could be the one in the document: the tree just does not
        // say when they lived.
        certainty = 'probable';
        why = ['their {0} is dated {1}, but the tree has {2} more with that name and no dates', event, year, undated];
      } else if (sole && exact) {
        certainty = 'certain';
        why =
          namesakes > 1
            ? ['of {0} namesakes, only this one has a fitting event ({1}) in {2}', namesakes, event, year]
            : ['the only one in the tree with that name, and their {0} is dated {1}', event, year];
      } else if (sole) {
        certainty = 'probable';
        why = ['the only one with that name, but their {0} is dated {1}', event, e.year];
      } else {
        certainty = 'uncertain';
        why = ['{0} namesakes with a nearby date', bestPerPerson.size];
      }

      candidates.push({
        gramps_id: e.gramps_id,
        name: e.person,
        event: e.event_id,
        event_type: e.type,
        year: e.year,
        offset,
        certainty,
        reason: explain(why),
        why,
      });
    }

    return candidates.sort((a, b) => a.offset - b.offset || a.name.localeCompare(b.name));
  }

  /**
   * Candidates for a marriage, matching both spouses.
   *
   * Both names leading to the same event is the firmest signal in the whole
   * matching process: two namesakes married in the same year is vanishingly
   * rare. It holds even when the spouse was found by parts, because appearing
   * in that same wedding confirms they are who the document says, even if the
   * tree gives them an extra surname.
   */
  forCouple(
    name: string,
    name2: string | null,
    year: number | null,
    recordType?: string | null,
  ): { first: Candidate[]; second: Candidate[]; event: string | null } {
    const first = year === null ? this.forUndated(name, recordType) : this.for(name, year, recordType);
    if (!name2) return { first, second: [], event: null };

    const second = year === null ? this.forUndated(name2, recordType) : this.for(name2, year, recordType);

    const firstEvents = new Set(first.map((c) => c.event).filter(Boolean));
    const shared = second.find((c) => c.event && firstEvents.has(c.event));

    if (!shared) {
      // Both are in the tree but in different weddings: the document and the
      // tree contradict each other. Lowering the certainty is the honest
      // thing; calling it certain would assert a marriage the tree denies.
      const contradictory = first.length > 0 && second.length > 0;
      const lower = (list: Candidate[]): Candidate[] =>
        list.map((c) => {
          if (c.certainty !== 'certain') return c;
          const why: Why = ['{0}, but the tree does not have them married to who the document says', { why: c.why }];
          return { ...c, certainty: 'probable' as const, reason: explain(why), why };
        });
      return contradictory
        ? { first: lower(first), second: lower(second), event: null }
        : { first, second, event: null };
    }

    // The whole couple fits: both rise to certain, above what either name
    // would say on its own. With no date to confirm it, the most that is said
    // is probable: they were married to each other, but not when the document
    // says.
    const raise = (list: Candidate[]): Candidate[] =>
      list.map((c) => {
        if (c.event !== shared.event) return c;
        const why: Why = ['both spouses in the same {0} of {1}', { event: c.event_type }, c.year];
        return { ...c, certainty: year === null ? ('probable' as const) : ('certain' as const), reason: explain(why), why };
      });

    return { first: raise(first), second: raise(second), event: shared.event };
  }
}

/** Role proposed for whoever gives the document its name. */
export function suggestedRole(recordType: string | null | undefined): string {
  return (recordType && ROLE_BY_RECORD_TYPE[recordType]) || 'other';
}
