/** What is left to find. */

import { formatNumber, plural, tr } from './i18n.js';
import { esc, fetchJson } from './common.js';
import { main, RECORD_TYPES, state } from './state.js';
import { clearFilters, goTo } from './app.js';

/**
 * Which facts in the tree have no document backing them up.
 *
 * This is the one screen that looks not at what is held but at what is
 * missing: it turns the archive into a work plan for the next visit.
 */
export async function showGaps() {
  main.innerHTML = `<p class="loading">${tr('Crossing the tree with the archive…')}</p>`;

  let r;
  try {
    r = await fetchJson('/api/gaps');
  } catch {
    main.innerHTML = `
      <div class="review-end">
        <h1>${tr('The Gramps tree is needed')}</h1>
        <p class="search-summary">
          ${tr(`This screen crosses the facts in your tree with the documents you
          hold. Connect it from <strong>Home</strong>.`)}
        </p>
      </div>`;
    return;
  }

  if (r.total === 0) {
    main.innerHTML = `
      <div class="review-end">
        <h1>${tr('Nothing to cross yet')}</h1>
        <p class="search-summary">
          ${tr(`Link documents to people in the tree from each document's record,
          and what is left to find will appear here.`)}
        </p>
      </div>`;
    return;
  }

  const pct = r.total > 0 ? Math.round((r.covered / r.total) * 100) : 0;

  main.innerHTML = `
    <h1>${tr('What is left to find')}</h1>
    <p class="search-summary">
      ${tr(`Of {0} documentable facts in your tree, you have a record for
      <strong>{1}</strong> ({2} %).
      <strong>{3}</strong> are missing.`, formatNumber(r.total), formatNumber(r.covered), pct, formatNumber(r.gaps.length))}
    </p>

    <div class="coverage-bar" role="img"
         aria-label="${tr('{0} per cent of the facts documented', pct)}">
      <div class="bc-fill" style="width:${pct}%"></div>
    </div>

    <div class="figures" style="margin-top:1.2rem">
      ${r.byType
        .map(
          (t) => `
        <button class="figure" data-gap-type="${esc(t.type)}" aria-pressed="false"
                title="${tr('List only these')}">
          <div class="n">${formatNumber(t.n)}</div>
          <div class="et">${tr('{0} with no document', esc(RECORD_TYPES[t.type] ?? t.type))}</div>
        </button>`,
        )
        .join('')}
    </div>

    <div class="scheme-head" style="margin-top:2rem">
      <h2>${tr('Still to find')}</h2>
      <a id="gaps-csv" href="/api/gaps/csv" download>${tr('Download all as CSV')}</a>
    </div>
    <p class="search-summary" style="margin-bottom:.8rem">
      ${tr(`Facts from the last 25 years are not listed: archives apply
      closure periods and those entries cannot be requested yet.`)}
    </p>
    <div id="lista-gaps"></div>`;

  gaps.list = r.gaps;
  gaps.type = null;
  renderGaps();
}

/** What is missing, and the only kind of record being listed, if any. */
const gaps = { list: [], type: null, places: [] };

/**
 * The list, by place: a visit is to one archive. Each place is filled in on
 * being opened, because a whole tree can have thousands of rows.
 */
function renderGaps() {
  const places = new Map();
  for (const g of gaps.list) {
    if (gaps.type && g.expected_record !== gaps.type) continue;
    const place = g.place ?? '';
    if (!places.has(place)) places.set(place, []);
    places.get(place).push(g);
  }
  // The places with the most to look for first; what has none, at the end.
  gaps.places = [...places].sort(
    ([a, x], [b, y]) => Number(a === '') - Number(b === '') || y.length - x.length || a.localeCompare(b),
  );

  document.getElementById('lista-gaps').innerHTML =
    gaps.places
      .map(
        ([place, rows], i) => `
      <details class="gap-place" data-gap-place="${i}"${gaps.places.length === 1 ? ' open' : ''}>
        <summary>${esc(place || tr('No place given in the tree'))}
          <span class="count">${formatNumber(rows.length)}</span></summary>
        <div class="list"></div>
      </details>`,
      )
      .join('') || `<p>${tr('Nothing is missing.')}</p>`;

  document.getElementById('gaps-csv').href =
    `/api/gaps/csv${gaps.type ? `?type=${encodeURIComponent(gaps.type)}` : ''}`;
  for (const b of document.querySelectorAll('[data-gap-type]')) {
    b.setAttribute('aria-pressed', String(b.dataset.gapType === gaps.type));
  }
}

// This event does not bubble: it has to be caught on its way down.
document.addEventListener(
  'toggle',
  (e) => {
    const place = e.target.closest?.('[data-gap-place]');
    if (!place?.open) return;
    const list = place.querySelector('.list');
    if (!list.hasChildNodes()) {
      const [name, rows] = gaps.places[place.dataset.gapPlace];
      const params = new URLSearchParams({ place: name });
      if (gaps.type) params.set('type', gaps.type);
      list.innerHTML =
        `<p class="gap-place-csv"><a href="/api/gaps/csv?${params}" download>${tr('Download this place as CSV')}</a></p>` +
        rows.map(gapRow).join('');
    }
  },
  true,
);

function gapRow(l) {
  return `
    <div class="row row-laguna">
      <div class="gap-record">${esc(RECORD_TYPES[l.expected_record] ?? l.expected_record)}</div>
      <div>
        <div class="gap-person">${esc(l.person)}</div>
        <div class="path">
          ${l.date ? esc(l.date) : tr('no date')}
          ${l.citations > 0 ? ` · <span class="gap-citations">${plural(l.citations, '{0} citation in Gramps', '{0} citations in Gramps')}</span>` : ''}
        </div>
      </div>
      <button data-search-gap="${esc(l.person)}" title="${tr('Search the archive')}">${tr('Search')}</button>
    </div>`;
}

// Clicking a gap searches for that person in the archive: the document may
// be indexed but not yet linked.
document.addEventListener('click', (e) => {
  const search = e.target.closest('[data-search-gap]');
  if (search) {
    clearFilters();
    state.query = search.dataset.searchGap;
    document.getElementById('q').value = state.query;
    goTo('search');
    return;
  }

  const byType = e.target.closest('[data-gap-type]');
  if (byType) {
    // A second click lists them all again.
    gaps.type = gaps.type === byType.dataset.gapType ? null : byType.dataset.gapType;
    renderGaps();
  }
});
