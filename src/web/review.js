/** The review of what was read from the file names. */

import { formatNumber, locale, plural, tr } from './i18n.js';
import { esc, fetchJson } from './common.js';
import {
  keyIsTaken, main, NON_RECORD_TYPES, readableYear, RECORD_TYPES, state, viewer, WARNINGS,
} from './state.js';
import { openDocument, previewPdfs } from './app.js';

/**
 * The indexer reads each file name and proposes a record. Most are correct,
 * so reviewing them is mostly confirming: the document and its record are
 * shown, and it is accepted or corrected with a single key.
 */
// `decided` are the records accepted or dismissed in this session, oldest to
// newest: the last one is the one «Undo» reverts.
// `after` is the last record fetched, where the next batch starts, and `busy`
// whether a decision is on its way to the server: pressing Enter twice must
// not decide twice.
// `choosing` is whether «Not a record» is asking what the document is instead.
export const review = {
  cola: [], idx: 0, total: 0, done: 0, decided: [], skipped: [], after: null, busy: false,
  choosing: false,
};

/** Puts the last decided record back in the queue. */
async function undoLastReview() {
  const d = review.decided[review.decided.length - 1];
  if (!d || review.busy) return;
  review.busy = true;
  try {
    const r = await fetch('/api/review/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documents: [d.id] }),
    });
    if (!r.ok) return;
  } catch {
    return;
  } finally {
    review.busy = false;
  }
  review.decided.pop();
  review.choosing = false;
  review.cola.splice(review.idx, 0, d);
  review.done = Math.max(0, review.done - 1);
  review.total++;
  renderReview();
}

const undoButton = () =>
  review.decided.length
    ? `<button id="rev-undo" class="rev-batch">${tr('↶ Undo the last one')} <kbd>Z</kbd></button>`
    : '';

const recentLink =
  `<button id="rev-recent" class="rev-batch">${tr('See what was reviewed recently')}</button>`;

export async function showReview() {
  main.innerHTML = `<p class="loading">${tr('Loading…')}</p>`;
  review.done = 0;
  review.choosing = false;
  review.after = null;
  // Starting again from the first brings back everything skipped anyway.
  review.skipped = [];
  await fetchQueue();
  renderReview();
}

/** Fetches the next batch. What was skipped is behind, and does not come back. */
async function fetchQueue() {
  const r = await fetchJson(
    `/api/review/queue?limit=25${review.after === null ? '' : `&after=${review.after}`}`,
  );
  review.cola = r.results;
  review.idx = 0;
  review.total = r.total;
  if (r.results.length > 0) review.after = r.results[r.results.length - 1].id;
}

/** Moves on to the next record, fetching another batch if this one is over. */
export async function nextReview() {
  review.idx++;
  review.choosing = false;
  if (review.idx >= review.cola.length && review.total > 0) await fetchQueue();
  renderReview();
}

export function renderReview() {
  // An answer that arrives late must not paint over another screen.
  if (state.section !== 'review') return;
  const d = review.cola[review.idx];

  if (!d) {
    main.innerHTML = `
      <div class="review-end">
        <h1>${review.total === 0 ? tr('Nothing left to review') : tr('End of the queue')}</h1>
        <p class="search-summary">
          ${review.done > 0 ? plural(review.done, 'You have reviewed {0} record.', 'You have reviewed {0} records.') : ''}
          ${review.total > 0 ? tr('{0} still to review.', formatNumber(review.total)) : ''}
        </p>
        ${review.total > 0 ? `<button id="rev-seguir">${tr('Start again from the first')}</button>` : ''}
        <p>${undoButton()} ${recentLink}</p>
      </div>`;
    return;
  }

  const avisos = JSON.parse(d.warnings ?? '[]');
  const img = d.thumbnail
    ? `<img src="/thumb/${esc(d.thumbnail)}" alt="">`
    : `<div class="no-img" ${(d.extension ?? '').toLowerCase() === '.pdf' ? 'data-mini-pdf' : ''}><span class="no-img-ext">${esc((d.extension ?? '').replace('.', '').toUpperCase())}</span></div>`;

  main.innerHTML = `
    <div class="review">
      <div class="rev-header">
        <span class="rev-progreso">
          ${tr('{0} to review / {1} of this batch', formatNumber(review.total), review.idx + 1)}
        </span>
        ${undoButton()}
        ${recentLink}
        ${
          (d.confidence ?? 0) >= 0.9
            ? `<button id="rev-batch" class="rev-batch">${tr('Accept all the reliable ones at once')}</button>`
            : ''
        }
        <span class="rev-confidence">${tr('Reading reliability: {0} %', Math.round((d.confidence ?? 0) * 100))}</span>
      </div>

      <div class="rev-body">
        <button class="rev-image" id="rev-open" title="${tr('Open in the viewer (V)')}">${img}</button>

        <div class="rev-record">
          <p class="rev-file">${esc(d.name)}</p>
          <p class="rev-path">${esc(d.unit_title ?? '')}</p>

          <dl class="rev-data">
            <dt>${tr('Type')}</dt><dd>${esc(RECORD_TYPES[d.record_type] ?? tr('not recognised'))}</dd>
            ${d.place ? `<dt>${tr('Place')}</dt><dd>${esc(d.place)}</dd>` : ''}
            ${
              // A census that names only its town has no people to show:
              // an empty row would read as if someone were missing.
              d.person || !d.place
                ? `<dt>${tr('People')}</dt>
            <dd>${esc(d.person ?? '—')}${d.person_2 ? ` <span style="opacity:.6">${tr('and')}</span> ${esc(d.person_2)}` : ''}</dd>`
                : ''
            }
            <dt>${tr('Year')}</dt><dd>${readableYear(d.year)}</dd>
            ${d.page ? `<dt>${tr('Page')}</dt><dd>${d.page}</dd>` : ''}
          </dl>

          ${
            avisos.length
              ? `<p class="rev-warnings">${avisos
                  .map((a) => `<span class="tag">${esc(WARNINGS[a] ?? a)}</span>`)
                  .join(' ')}</p>`
              : ''
          }

          ${review.choosing ? kindChoice() : `
          <div class="rev-actions">
            <button id="rev-accept" class="rev-yes">${tr('Accept')} <kbd>${tr('Enter')}</kbd></button>
            <button id="rev-correct">${tr('Correct')} <kbd>C</kbd></button>
            <button id="rev-dismiss">${tr('Not a record')} <kbd>N</kbd></button>
          </div>`}
          <p class="rev-help">
            <kbd>←</kbd> ${tr('back to the last skipped /')} <kbd>→</kbd> ${tr('skip without deciding /')} <kbd>V</kbd> ${tr('view the document')}
          </p>
        </div>
      </div>
    </div>`;
  previewPdfs(review.cola.slice(review.idx));
}

/**
 * What the document is, if it is not a record: a book, a press clipping, a
 * photograph. Its file name then becomes its title instead of its people.
 */
const kindChoice = () => `
  <div class="rev-kinds" role="group" aria-labelledby="rev-kinds-question">
    <p id="rev-kinds-question" class="rev-kinds-question">${tr('Not a record. What is it, then?')}</p>
    <div class="rev-kinds-list">
      ${NON_RECORD_TYPES.map(
        (t, i) => `<button data-rev-kind="${t}">${esc(RECORD_TYPES[t])} <kbd>${i + 1}</kbd></button>`,
      ).join('')}
    </div>
    <button id="rev-kinds-cancel" class="rev-batch">${tr('Cancel')} <kbd>Esc</kbd></button>
  </div>`;

/** Opens or closes the question of what the document is. */
function askKind(on) {
  if (review.busy || review.choosing === on) return;
  review.choosing = on;
  renderReview();
  if (on) main.querySelector('[data-rev-kind]')?.focus();
}

async function decideReview(action, kind) {
  const d = review.cola[review.idx];
  if (!d || review.busy) return;

  if (action === 'correct') {
    // Correcting means describing: the viewer opens with the form already
    // in place. Closing it resumes the queue, and the record counts as
    // settled if something was really described (the server decides on
    // save).
    await openDocument(d.id, -1, { editing: true });
    return;
  }

  review.busy = true;
  try {
    if (action !== 'skip') {
      const path = action === 'accept' ? '/api/review/accept' : '/api/review/dismiss';
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ documents: [d.id], ...(kind ? { record_type: kind } : {}) }),
      });
      if (!r.ok) return;
      review.done++;
      review.total = Math.max(0, review.total - 1);
      review.decided.push(d);
    } else {
      review.skipped.push(d);
    }
    await nextReview();
  } catch {
    // Offline. If the decision did not get through the record stays, so it is
    // not lost; if only the next batch failed, the end of this one is shown.
    renderReview();
  } finally {
    review.busy = false;
  }
}

/**
 * Brings back the last record skipped, in front of the one on screen.
 *
 * It is a stack of what was skipped and not a step back in the batch: the
 * queue is fetched in batches and each one replaces the last, so the record
 * skipped as the first of a batch would otherwise be out of reach. What was
 * accepted or dismissed is not here; that is what Undo is for.
 */
function backReview() {
  if (review.busy) return;
  const d = review.skipped.pop();
  if (!d) return;
  review.choosing = false;
  review.cola.splice(review.idx, 0, d);
  renderReview();
}

document.addEventListener('click', (e) => {
  const kind = e.target.closest('[data-rev-kind]');
  if (kind) void decideReview('dismiss', kind.dataset.revKind);
  else if (e.target.closest('#rev-kinds-cancel')) askKind(false);
  else if (e.target.closest('#rev-accept')) void decideReview('accept');
  else if (e.target.closest('#rev-dismiss')) askKind(true);
  else if (e.target.closest('#rev-correct')) void decideReview('correct');
  else if (e.target.closest('#rev-open')) {
    const d = review.cola[review.idx];
    if (d) void openDocument(d.id, -1);
  } else if (e.target.closest('#rev-seguir')) void showReview();
  else if (e.target.closest('#rev-batch')) void acceptReliableBatch();
  else if (e.target.closest('#rev-undo')) void undoLastReview();
  else if (e.target.closest('#rev-recent')) void showRecentReview();
  else if (e.target.closest('#rev-back')) {
    // showReview resets the counter, but not what was decided in the session.
    void showReview();
  }
});

/* ---------- What was reviewed recently ---------- */

const ago = (stamp) => {
  const t = new Date(`${stamp.replace(' ', 'T')}Z`);
  const min = Math.round((Date.now() - t.getTime()) / 60000);
  if (min < 1) return tr('just now');
  if (min < 60) return tr('{0} min ago', min);
  if (min < 1440) return tr('{0} h ago', Math.round(min / 60));
  return t.toLocaleDateString(locale);
};

async function showRecentReview() {
  main.innerHTML = `<p class="loading">${tr('Loading…')}</p>`;
  let r;
  try {
    r = await fetchJson('/api/review/recent');
  } catch {
    main.innerHTML = `<p>${tr('Could not load what was reviewed.')}</p>`;
    return;
  }

  const batches = r.batches
    .map(
      (b) => `<li class="rec-row">
        <div class="rec-text">
          <strong>${tr('Accepted in one go: {0} records', formatNumber(b.n))}</strong>
          <span class="rec-meta">${ago(b.decided_at)}</span>
        </div>
        <button class="minor-button" data-rec-batch="${esc(b.batch)}">${tr('Undo the batch')}</button>
      </li>`,
    )
    .join('');

  const rows = r.individual
    .map(
      (x) => `<li class="rec-row">
        <div class="rec-text">
          <strong>${esc(x.person ?? x.name)}</strong>
          <span class="rec-meta">
            ${esc(RECORD_TYPES[x.record_type] ?? tr('not recognised'))} · ${readableYear(x.year)} ·
            ${x.status === 'accepted' ? tr('accepted') : tr('dismissed')} ${ago(x.decided_at)}
          </span>
          <span class="rec-meta">${esc(x.name)}</span>
        </div>
        <button class="minor-button" data-rec-correct="${x.id}">${tr('Correct')}</button>
        <button class="minor-button" data-rec-undo="${x.id}">${tr('Back to the queue')}</button>
      </li>`,
    )
    .join('');

  main.innerHTML = `
    <div class="rev-recent">
      <div class="scheme-head">
        <h1>${tr('Recently reviewed')}</h1>
        <button id="rev-back" class="minor-button">${tr('← Back to the review')}</button>
      </div>
      <p class="search-summary">
        ${tr(`«Back to the queue» undoes the decision and the record reappears to be reviewed.
        «Correct» opens the document to describe it by hand.`)}
      </p>
      ${batches || rows ? `<ul class="rec-list">${batches}${rows}</ul>` : `<p>${tr('Nothing yet.')}</p>`}
    </div>`;
}

document.addEventListener('click', async (e) => {
  const batch = e.target.closest('[data-rec-batch]');
  const one = e.target.closest('[data-rec-undo]');
  const correct = e.target.closest('[data-rec-correct]');

  if (correct) {
    await openDocument(Number(correct.dataset.recCorrect), -1, { editing: true });
    return;
  }
  if (!batch && !one) return;

  const body = batch
    ? { batch: batch.dataset.recBatch }
    : { documents: [Number(one.dataset.recUndo)] };
  try {
    const r = await fetch('/api/review/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error();
    // What is undone here is no longer «the last one» of the session.
    review.decided = [];
  } catch {
    alert(tr('Could not undo it.'));
    return;
  }
  void showRecentReview();
});

/**
 * Accepts in one go every record that was read well.
 *
 * The indexer gets the vast majority right; reviewing one by one what is
 * already correct is wasted work. The doubtful ones still go through review.
 */
async function acceptReliableBatch() {
  if (!confirm(
      tr('Every record read with high reliability will be accepted as good.\n\nYou can undo it later from «See what was reviewed recently».'),
    )) return;

  main.innerHTML = `<p class="loading">${tr('Accepting records…')}</p>`;
  const batch = `l${Date.now().toString(36)}`;

  try {
    let accepted = 0;
    // It is done in batches so thousands of ids are not sent at once.
    for (;;) {
      const r = await fetchJson('/api/review/queue?limit=50');
      const fiables = r.results.filter((x) => (x.confidence ?? 0) >= 0.9).map((x) => x.id);
      if (fiables.length === 0) break;

      const resp = await fetch('/api/review/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ documents: fiables, batch }),
      });
      if (!resp.ok) break;
      accepted += fiables.length;
    }
    review.decided = []; // the batch is undone whole from the list

    review.done += accepted;
    await showReview();
  } catch {
    await showReview();
  }
}

// Review shortcuts, only while that screen is in front.
document.addEventListener('keydown', (e) => {
  if (state.section !== 'review' || !viewer.hidden) return;
  if (keyIsTaken(e) || e.repeat) return;
  // Nor over the list of what was reviewed recently, or while it loads: the
  // key would decide on a record that is not on screen.
  if (!main.querySelector('.review, .review-end')) return;

  // While asking what the document is, a number answers and Esc takes the
  // question back; nothing else decides on the record.
  if (review.choosing) {
    const kind = NON_RECORD_TYPES[Number(e.key) - 1];
    if (kind) void decideReview('dismiss', kind);
    else if (e.key === 'Escape') askKind(false);
    else return;
    e.preventDefault();
    return;
  }

  switch (e.key) {
    case 'Enter':
      void decideReview('accept');
      break;
    case 'c':
    case 'C':
      void decideReview('correct');
      break;
    case 'n':
    case 'N':
      askKind(true);
      break;
    case 'ArrowRight':
      void decideReview('skip');
      break;
    case 'ArrowLeft':
      backReview();
      break;
    case 'z':
    case 'Z':
      void undoLastReview();
      break;
    case 'v':
    case 'V': {
      const d = review.cola[review.idx];
      if (d) void openDocument(d.id, -1);
      break;
    }
    default:
      return;
  }
  e.preventDefault();
});
