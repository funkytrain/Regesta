/** People: who in the tree each document is about. */

import { formatNumber, plural, tr } from './i18n.js';
import { esc, fetchJson, sendJson } from './common.js';
import { keyIsTaken, main, readableYear, RECORD_TYPES, state, viewer } from './state.js';
import { isBrowserFilter, setBrowserFilter } from './browser.js';
import { showList } from './manage-list.js';
import { goTo, openDocument, previewPdfs, renderBrowser, roleLabel, showDate } from './app.js';

/**
 * Identifies in Gramps whoever gives each document its name.
 *
 * This is the sibling of the review, but one step further in: there you
 * confirm *what* the document says, here *who* it is about. What decides
 * between two namesakes is always the date, so each candidate is shown with
 * the year of the fact that supports it.
 */
// `after` and `busy` work as in the review. `skipped` is what ← brings back:
// each entry is a document as it was, and whoever was ruled out in that step.
const matches = {
  queue: [], idx: 0, skipped: [], done: 0, total: 0, certain_count: 0, reviewed: 0, chosen: new Map(),
  after: null, busy: false,
};

export const showPeople = () => (state.peopleView === 'linked' ? showLinkedPeople() : showMatches());

const peopleSwitch = () => `
  <nav class="people-switch">
    <button data-people-view="queue"${state.peopleView === 'queue' ? ' class="active"' : ''}>${tr('To identify')}</button>
    <button data-people-view="linked"${state.peopleView === 'linked' ? ' class="active"' : ''}>${tr('Linked')}</button>
  </nav>`;

/** Why someone is proposed: a sentence, and what goes in its gaps. */
export function explain([sentence, ...parts]) {
  return tr(sentence, ...parts.map((x) =>
    x.event ? tr(x.event).toLowerCase() : x.why ? explain(x.why) : x));
}

/** Someone of the tree, told apart from their namesakes. */
const labelOf = (p) => (p.gramps_id ? `${p.name} (${p.gramps_id})` : p.name);

const mergeNotice = (from, into) =>
  plural(
    from.reduce((n, p) => n + p.uses, 0),
    '{1} will become "{2}" in {0} document. This cannot be undone.',
    '{1} will become "{2}" in {0} documents. This cannot be undone.',
    from.map((p) => `"${p.name}"`).join(', '),
    labelOf(into),
  );

const mergePeople = (from, into) => sendJson('POST', '/api/people/merge', { from: from.map((p) => p.id), ...into });

/**
 * Everyone linked to a document. Whoever is recorded only here can be
 * corrected and merged; those of the tree are corrected in Gramps, but another
 * can be merged into them.
 */
const LINKED = {
  count: (n) => plural(n, '{0} person', '{0} people'),
  empty: tr('Nobody yet. Link a document from its record, or from To identify.'),
  load: async () =>
    (await fetchJson('/api/people/list')).map((p) => ({
      ...p,
      key: String(p.id),
      detail: p.gramps_id ?? tr('Local'),
      also: p.spellings,
      link: `#/search?person=${p.id}`,
    })),
  fields: [['name', tr('Name')]],
  label: labelOf,
  editable: (p) => !p.gramps_id,
  save: async (item, { name }) => {
    try {
      await sendJson('PUT', `/api/person/${item.id}`, { name });
    } catch (e) {
      const known = e.told?.exists;
      if (!known) throw e;
      if (!confirm(`${e.message}\n\n${tr('Merge "{0}" into it? This cannot be undone.', item.name)}`)) throw e;
      await mergePeople([item], { into: known.id });
    }
  },
  targets: (picked) => {
    const ofTheTree = picked.filter((p) => p.gramps_id);
    return ofTheTree.length > 1 ? [] : ofTheTree.length ? ofTheTree : picked;
  },
  noTarget: tr('Two people of the tree can only be merged in Gramps.'),
  merge: (from, into) => mergePeople(from, { into: into.id }),
  mergeNotice,
  search: {
    label: tr('Who they are in the tree'),
    hint: tr('Search the tree by name…'),
    none: tr('Nobody in the tree by that name.'),
    find: async (text) =>
      (await fetchJson(`/api/gramps/people?q=${encodeURIComponent(text)}`)).map((p) => ({
        ...p,
        name: [p.name, p.surname].filter(Boolean).join(' ') || p.gramps_id,
      })),
    notice: (item, into) => mergeNotice([item], into),
    choose: (item, into) => mergePeople([item], { gramps_id: into.gramps_id }),
    is: (p, into) => p.gramps_id === into.gramps_id,
  },
  remove: (items) => sendJson('POST', '/api/people/delete', { people: items.map((p) => p.id) }),
  removable: (p) => !p.gramps_id && p.uses === 0,
  removeNotice: (items) =>
    items.length === 1
      ? tr('Delete "{0}"? No document is linked to them.', items[0].name)
      : tr('Delete {0} people no document is linked to?', items.length),
};

const showLinkedPeople = () => showList(main, LINKED, peopleSwitch(), () => void renderBrowser());

// Filter boxes of the People and Places tabs in the side browser. The counts
// are not searched, only the names.
// The text is kept when an item is chosen and the list repaints; it goes only
// when the box is emptied or cleared.
document.addEventListener('input', (e) => {
  if (isBrowserFilter(e.target.id)) setBrowserFilter(e.target.id, e.target.value);
});

document.addEventListener('click', (e) => {
  const clear = e.target.closest('[data-clear-filter]');
  if (!clear) return;
  setBrowserFilter(clear.dataset.clearFilter, '');
  document.getElementById(clear.dataset.clearFilter)?.focus();
});

document.addEventListener('click', (e) => {
  const view = e.target.closest('[data-people-view]');
  if (!view) return;
  state.peopleView = view.dataset.peopleView;
  goTo('people');
});

async function showMatches() {
  main.innerHTML = `<p class="loading">${tr('Matching against the tree…')}</p>`;
  matches.done = 0;
  matches.after = null;
  // Starting again from the first brings back everything skipped anyway.
  matches.skipped = [];

  try {
    await fetchMatches();
  } catch (e) {
    main.innerHTML = `${peopleSwitch()}<div class="review-end"><h1>${tr('Cannot match')}</h1>
      <p class="search-summary">${tr('{0}. Connect the Gramps tree from Settings.', esc(e.message))}</p></div>`;
    return;
  }
  renderMatch();
}

/** Fetches the next batch. What was left for later is behind, and does not come back. */
async function fetchMatches() {
  const r = await fetchJson(
    `/api/matches/queue?limit=25${matches.after === null ? '' : `&after=${matches.after}`}`,
  );
  matches.queue = r.results ?? [];
  matches.idx = 0;
  matches.chosen.clear();
  matches.total = r.total ?? matches.queue.length;
  matches.certain_count = r.certain_count ?? 0;
  matches.reviewed = r.reviewed ?? 0;
  if (matches.queue.length > 0) matches.after = matches.queue[matches.queue.length - 1].document;
}

function renderMatch() {
  // An answer that arrives late must not paint over another screen.
  if (state.section !== 'people' || state.peopleView !== 'queue') return;
  paintMatch();
  main.insertAdjacentHTML('afterbegin', peopleSwitch());
}

function paintMatch() {
  const s = matches.queue[matches.idx];

  if (!s) {
    const remaining = matches.total > 0;

    // Only reviewed records are offered here. With none reviewed, "nothing
    // left" would read as if the work were done when it has not started.
    if (!remaining && matches.done === 0) {
      main.innerHTML = `
        <div class="review-end">
          <h1>${matches.reviewed ? tr('No matches in the tree') : tr('Nothing to match yet')}</h1>
          <p class="search-summary">
            ${
              matches.reviewed
                ? tr(
                    `None of your {0} reviewed records matches a person in your Gramps
                     tree by name and date, or they are already linked.`,
                    formatNumber(matches.reviewed),
                  )
                : tr(`This screen proposes people from your Gramps tree for the records
                     you have reviewed, and you have not reviewed any yet.`)
            }
            ${tr(`Review more records in <strong>Review</strong> and the ones the tree can
                 identify will appear here.`)}
          </p>
          <button id="sug-go-review">${tr('Go to Review')}</button>
        </div>`;
      return;
    }

    main.innerHTML = `
      <div class="review-end">
        <h1>${remaining ? tr('End of the queue') : tr('Nothing left to identify')}</h1>
        <p class="search-summary">
          ${matches.done > 0 ? plural(matches.done, 'You have identified {0} person.', 'You have identified {0} people.') : ''}
          ${remaining
            ? tr('{0} still to identify.', formatNumber(matches.total))
            : tr('As you review more records, the ones the tree can identify will appear here.')}
        </p>
        ${remaining ? `<button id="sug-next">${tr('Start again from the first')}</button>` : ''}
      </div>`;
    return;
  }

  const img = s.thumbnail
    ? `<img src="/thumb/${esc(s.thumbnail)}" alt="">`
    : `<div class="no-img" ${(s.extension ?? '').toLowerCase() === '.pdf' ? 'data-mini-pdf' : ''}><span class="no-img-ext">${esc((s.extension ?? '').replace('.', '').toUpperCase())}</span></div>`;

  main.innerHTML = `
    <div class="review">
      <div class="rev-header">
        <span class="rev-progreso">
          ${tr('{0} to identify / {1} of this batch', formatNumber(matches.total), matches.idx + 1)}
        </span>
        ${matches.certain_count > 1 ? `<button id="sug-lote" class="rev-batch">${tr('Link the {0} certain ones', formatNumber(matches.certain_count))}</button>` : ''}
        ${s.couple ? `<span class="rev-confidence">${tr('Both spouses match')}</span>` : ''}
      </div>

      <div class="rev-body">
        <button class="rev-image" id="sug-open" title="${tr('Open in the viewer (V)')}">${img}</button>

        <div class="rev-record">
          <p class="rev-file">${esc(s.file)}</p>
          <p class="rev-path">${esc(s.unit_title ?? '')}</p>

          <dl class="rev-data">
            <dt>${tr('Record type')}</dt><dd>${esc(RECORD_TYPES[s.record_type] ?? tr('not recognised'))}</dd>
            <dt>${tr('Year')}</dt><dd>${readableYear(s.year)}</dd>
            <dt>${tr('Role')}</dt><dd>${esc(roleLabel(s.role))}</dd>
          </dl>

          ${s.unreviewed ? `<p class="rev-help">${tr('Not reviewed yet: the name comes from the file name, so check it against the image.')}</p>` : ''}
          ${s.people.map((p, i) => personBlock(p, i)).join('')}

          <div class="rev-actions">
            <button id="sug-accept" class="rev-yes">${tr('Link')} <kbd>${tr('Enter')}</kbd></button>
            <button id="sug-skip">${tr('Not now')} <kbd>→</kbd></button>
            ${s.people.some((p) => p.candidates.length > 0)
              ? `<button id="sug-none">${s.people.flatMap((p) => p.candidates).length > 1 ? tr('None of them') : tr('Not this person')} <kbd>N</kbd></button>`
              : ''}
          </div>
          <p class="rev-help">
            ${tr('What you link can be changed later, from the entry.')}
            <br><kbd>←</kbd> ${tr('back to the last skipped or ruled out /')} <kbd>→</kbd> ${tr('skip without deciding')}
            <br>${tr('Whoever you rule out is not proposed for this document again. Anyone else in the tree still can be.')}
            ${s.people.length > 1 ? '<br>' + tr('Anyone you leave unticked stays pending: the document will come back for them.') : ''}
          </p>
        </div>
      </div>
    </div>`;
  previewPdfs(
    matches.queue.slice(matches.idx, matches.idx + 3).map((q) => ({
      id: q.document,
      extension: q.extension,
      get thumbnail() {
        return q.thumbnail;
      },
      set thumbnail(v) {
        q.thumbnail = v;
      },
    })),
  );
}

/** When, where and whose, which is what tells namesakes apart. */
export function portraitLines({ gramps_id: id, portrait }) {
  const lines = (portrait?.events ?? []).map(
    (e) => `<b>${esc(tr(e.type))}</b> ${esc([e.date && showDate(e.date), e.place].filter(Boolean).join(' · ') || '—')}`,
  );
  if (portrait?.parents.length) lines.push(`<b>${tr('Parents')}</b> ${esc(portrait.parents.join(', '))}`);
  if (portrait?.spouses.length) lines.push(`<b>${tr('Spouse')}</b> ${esc(portrait.spouses.join(', '))}`);
  return `<span class="sug-facts"><code>${esc(id)}</code>${lines.map((l) => `<span>${l}</span>`).join('')}</span>`;
}

/** A spouse or the subject, with their candidates from the tree. */
function personBlock(p, idx) {
  if (p.candidates.length === 0) {
    return `<div class="sug-person">
      <p class="sug-read">${esc(p.name)}</p>
      <p class="sug-empty">${tr('Not in the tree, or recorded under another spelling')}</p>
    </div>`;
  }

  const key = String(idx);
  if (!matches.chosen.has(key)) {
    // An uncertain candidate comes unticked: if it did not, pressing Enter
    // would be enough to accept an identification the matching itself does
    // not support. Only the first one comes ticked; the rest are for whoever
    // knows the document names more than one (twins, namesakes).
    const first = p.candidates[0];
    matches.chosen.set(key, new Set(first.certainty === 'uncertain' ? [] : [first.gramps_id]));
  }
  const chosen = matches.chosen.get(key);

  const options = p.candidates
    .map(
      (c) => `
      <label class="sug-option ${chosen.has(c.gramps_id) ? 'elegida' : ''}">
        <input type="checkbox" name="sug-${idx}" value="${esc(c.gramps_id)}"
               data-person="${idx}" ${chosen.has(c.gramps_id) ? 'checked' : ''}>
        <span class="sug-name">${esc(c.name)}</span>
        <span class="tag cert-${esc(c.certainty)}">${esc(tr(c.certainty))}</span>
        ${portraitLines(c)}
        <span class="sug-reason">${c.event_type ? tr('{0} of {1}', esc(tr(c.event_type)), c.year) + ' · ' : ''}${esc(explain(c.why))}</span>
        ${p.candidates.length > 1
          ? `<button type="button" class="sug-reject" data-reject="${esc(c.gramps_id)}">${tr('Not this person')}</button>`
          : ''}
      </label>`,
    )
    .join('');

  return `<div class="sug-person">
    <p class="sug-read">${esc(p.name)}</p>
    <div class="sug-options">${options}</div>
  </div>`;
}

/** Saves the chosen links and moves on to the next document. */
async function decideMatch(action) {
  const s = matches.queue[matches.idx];
  if (!s || matches.busy) return;

  if (action === 'link') {
    const links = [];
    s.people.forEach((p, i) => {
      const chosen = matches.chosen.get(String(i));
      for (const c of p.candidates) {
        if (!chosen?.has(c.gramps_id) || links.some((l) => l.gramps_id === c.gramps_id)) continue;
        links.push({
          document: s.document,
          gramps_id: c.gramps_id,
          name: c.name,
          role: s.role,
          // Somebody has looked at it: how sure the matching was no longer counts.
          certainty: 'certain',
        });
      }
    });
    // The document leaves the queue only when everyone the tree could
    // identify in it has been linked. If someone was left out it stays, and
    // comes back for them.
    const settled = s.people.every(
      (p, i) => p.candidates.length === 0 || (matches.chosen.get(String(i))?.size ?? 0) > 0,
    );

    if (links.length > 0) {
      matches.busy = true;
      try {
        const r = await fetch('/api/matches/accept', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ links }),
        });
        if (!r.ok) throw new Error(tr('not saved'));
        matches.done += links.length;
        if (settled) matches.total = Math.max(0, matches.total - 1);
      } catch {
        return; // offline: do not advance, so the decision is not lost
      } finally {
        matches.busy = false;
      }
    }
  }

  if (action === 'skip') matches.skipped.push({ row: s });
  await advance();
}

/** Moves on to the next document, fetching another batch if this one is done. */
async function advance() {
  matches.chosen.clear();
  matches.idx++;
  if (matches.idx >= matches.queue.length && matches.total > 0) {
    matches.busy = true;
    try {
      await fetchMatches();
    } catch {
      /* offline: the end of this batch is shown */
    } finally {
      matches.busy = false;
    }
  }
  renderMatch();
}

/**
 * Rules people out for the document on screen: they are not proposed for it
 * again. With nobody left to choose from, the document leaves the queue.
 */
async function rejectCandidates(ids) {
  const s = matches.queue[matches.idx];
  if (!s || matches.busy || ids.length === 0) return;

  matches.busy = true;
  try {
    const r = await sendJson('POST', '/api/matches/reject', { document: s.document, gramps_ids: ids });
    if (!r.ok) throw new Error(tr('not saved'));
  } catch {
    return; // offline: the candidate stays, so the decision is not lost
  } finally {
    matches.busy = false;
  }

  matches.skipped.push({ row: s, rejected: ids });
  const people = s.people.flatMap((p) => {
    const candidates = p.candidates.filter((c) => !ids.includes(c.gramps_id));
    return candidates.length === 0 && p.candidates.length > 0 ? [] : [{ ...p, candidates }];
  });
  if (people.some((p) => p.candidates.length > 0)) {
    matches.queue[matches.idx] = { ...s, people, couple: s.couple && people.length === s.people.length };
    matches.chosen.clear();
    renderMatch();
    return;
  }
  matches.total = Math.max(0, matches.total - 1);
  await advance();
}

/**
 * Links in one stroke everything about which no doubt is possible.
 *
 * The server resolves it over the whole archive, not over the batch on
 * screen: pressing the button once per batch would be exactly the repetitive
 * work this screen exists to save.
 */
async function acceptCertainMatches() {
  if (matches.certain_count === 0) return;
  if (
    !confirm(
      tr(
        '{0} documents whose identification admits no doubt will be linked:\na unique name in the tree and a matching date.\n\nYou can undo any of them from its entry.',
        formatNumber(matches.certain_count),
      ),
    )
  ) {
    return;
  }

  main.innerHTML = `<p class="loading">${tr('Linking…')}</p>`;
  try {
    const r = await fetch('/api/matches/accept-certain', { method: 'POST' });
    if (!r.ok) throw new Error(tr('it could not be linked'));
    matches.done += (await r.json()).saved ?? 0;
  } catch {
    /* it reloads either way: what was saved will show, what was not stays queued */
  }
  await showMatches();
}

/** Brings back the last document skipped, or whoever was last ruled out. */
async function backMatch() {
  if (matches.busy) return;
  const last = matches.skipped.at(-1);
  if (!last) return;
  const { row, rejected } = last;

  if (rejected) {
    matches.busy = true;
    try {
      const r = await sendJson('POST', '/api/matches/reject', {
        document: row.document, gramps_ids: rejected, undo: true,
      });
      if (!r.ok) throw new Error(tr('not saved'));
    } catch {
      return;
    } finally {
      matches.busy = false;
    }
  }

  matches.skipped.pop();
  // Still on screen if only some of its candidates were ruled out.
  if (matches.queue[matches.idx]?.document === row.document) {
    matches.queue[matches.idx] = row;
  } else {
    matches.queue.splice(matches.idx, 0, row);
    if (rejected) matches.total++;
  }
  matches.chosen.clear();
  renderMatch();
}

document.addEventListener('change', (e) => {
  const option = e.target.closest('[data-person]');
  if (!option) return;
  const chosen = matches.chosen.get(option.dataset.person) ?? new Set();
  if (option.checked) chosen.add(option.value);
  else chosen.delete(option.value);
  matches.chosen.set(option.dataset.person, chosen);
  option.closest('.sug-option')?.classList.toggle('elegida', option.checked);
});

document.addEventListener('click', (e) => {
  const reject = e.target.closest('[data-reject]');
  if (reject) {
    // Inside the label: without this the click would tick the box too.
    e.preventDefault();
    void rejectCandidates([reject.dataset.reject]);
    return;
  }
  if (e.target.closest('#sug-none')) void rejectAll();
  else if (e.target.closest('#sug-accept')) void decideMatch('link');
  else if (e.target.closest('#sug-skip')) void decideMatch('skip');
  else if (e.target.closest('#sug-next')) void showMatches();
  else if (e.target.closest('#sug-go-review')) void goTo('review');
  else if (e.target.closest('#sug-lote')) void acceptCertainMatches();
  else if (e.target.closest('#sug-open')) {
    const s = matches.queue[matches.idx];
    if (s) void openDocument(s.document, -1);
  }
});

const rejectAll = () =>
  rejectCandidates([
    ...new Set((matches.queue[matches.idx]?.people ?? []).flatMap((p) => p.candidates.map((c) => c.gramps_id))),
  ]);

// Matching shortcuts, only while that screen is in front.
document.addEventListener('keydown', (e) => {
  if (state.section !== 'people' || state.peopleView !== 'queue' || !viewer.hidden) return;
  // A candidate's box that was just ticked keeps the focus, and Enter on it
  // would otherwise be taken as "typing in a field" and not link anything.
  const onOption = e.target.matches?.('.sug-option input');
  if ((keyIsTaken(e) && !(onOption && !e.ctrlKey && !e.altKey && !e.metaKey)) || e.repeat) return;
  if (!main.querySelector('.review, .review-end')) return; // no record on screen nor an end of queue

  switch (e.key) {
    case 'Enter':
      void decideMatch('link');
      break;
    case 'ArrowRight':
      void decideMatch('skip');
      break;
    case 'ArrowLeft':
      void backMatch();
      break;
    case 'n':
    case 'N':
      void rejectAll();
      break;
    case 'v':
    case 'V': {
      const s = matches.queue[matches.idx];
      if (s) void openDocument(s.document, -1);
      break;
    }
    default:
      return;
  }
  e.preventDefault();
});
