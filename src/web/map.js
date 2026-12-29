/** The map: how documents, people and places hold together. */

import { formatNumber, locale, plural, tr } from './i18n.js';
import { esc, fetchJson, fold, sendJson } from './common.js';
import { main, RECORD_TYPES, state } from './state.js';
import { goTo, renderBrowser, roleLabel } from './app.js';
import { explain, portraitLines } from './people.js';
import { layout } from './map-layout.js';
import { attachMap, hideCard } from './map-view.js';

const KIN = {
  parent: tr('Father or mother'),
  child: tr('Son or daughter'),
  spouse: tr('Spouse'),
  sibling: tr('Brother or sister'),
  close: tr('Close family'),
};

/** The last one ruled out, to be able to take it back. */
let ruledOut = null;
/** The address of the map asked to be drawn whole. Another one is summed up again. */
let whole = null;
/** Asked for the drawing where it does not fit and the list is shown instead. */
let drawnAnyway = false;
let drawing = 0;

export async function showMap() {
  const turn = ++drawing;
  const at = state.mapAt;
  hideCard();
  const all = whole !== null && whole === at;
  main.innerHTML = `<p class="loading">${tr('Looking for connections… The first time, a large archive takes a few seconds.')}</p>`;

  const [, kind, id] = /^(\w+):(.*)$/s.exec(at ?? '') ?? [];
  let data;
  let roles = [];
  try {
    if (kind === 'path') {
      const [from, to] = id.split('~');
      data = await fetchJson(`/api/map/path?${new URLSearchParams({ from, to: to ?? '' })}`);
    } else if (at) {
      const params = new URLSearchParams(kind ? { [kind]: id } : {});
      if (all) params.set('all', '1');
      [data, { roles }] = await Promise.all([fetchJson(`/api/map/around?${params}`), fetchJson('/api/roles')]);
    } else {
      data = await fetchJson('/api/map/findings');
    }
  } catch (e) {
    if (turn !== drawing || state.section !== 'map') return;
    main.innerHTML =
      e.status === 503
        ? `<div class="review-end"><h1>${tr('The Gramps tree is needed')}</h1>
             <p class="search-summary">${tr('The map looks for the people of your tree in the documents. Connect it from <strong>Settings</strong>.')}</p>
             <button data-go="settings">${tr('Go to Settings')}</button></div>`
        : `<div class="review-end"><h1>${esc(e.message)}</h1>
             <button data-go="map">${tr('See where to look')}</button></div>`;
    return;
  }
  if (turn !== drawing || state.section !== 'map') return;
  main.innerHTML = kind === 'path' ? pathPage(data) : at ? aroundPage(data, roles, all) : findingsPage(data);

  const view = main.querySelector('.cmap-view');
  if (!view) return;
  const { center, lines } = data;
  const nodes = [center, ...data.nodes];
  attachMap(view, { key: all ? `${at}&all` : at, nodes, lines, sheet: layout(nodes, lines), about: (what) => aboutOf(what, data) });
}

/** A box to find someone of the tree. `then` is the address, but for who. */
const searchBox = (then = 'person:', label = tr('Put someone of the tree at the centre…')) => `
  <div class="map-search">
    <input type="search" autocomplete="off" data-map-find="${esc(then)}" placeholder="${esc(label)}" aria-label="${esc(label)}">
    <div class="map-found"></div>
  </div>`;

const ROMAN = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;

/** A file name all in capitals, said without shouting. The rest, as it is. */
export function calm(text) {
  if (/\p{Ll}/u.test(text)) return text;
  return text.replace(/\p{L}+/gu, (word, i) => {
    if (word.length > 1 && ROMAN.test(word)) return word;
    const low = word.toLowerCase();
    return i > 0 && word.length < 3 ? low : word[0] + low.slice(1);
  });
}

const docLabel = (d) => [RECORD_TYPES[d.type] ?? RECORD_TYPES.unknown, d.year].filter(Boolean).join(' · ');
/** Of that, what the title does not say already. Often, nothing. */
const beyondTitle = (d) => [RECORD_TYPES[d.type === 'unknown' ? null : d.type], d.year]
  .filter((x) => x && !fold(d.title).includes(fold(x)))
  .join(' · ');
const inWords = new Intl.ListFormat(locale, { type: 'conjunction' });

/** Names in a sentence: the first few, and how many more. */
function listed(names, most = 4) {
  const shown = names.length > most ? names.slice(0, most - 1) : names;
  const rest = names.length - shown.length;
  return inWords.format(rest ? [...shown, tr('{0} more', formatNumber(rest))] : shown);
}

/* ---------- Where to look ---------- */

/** How many of each kind are listed before asking for more. */
const AT_FIRST = 6;

/** One finding, one line, one thing to press: what is in it is on the map. */
const row = (at, title, side, about = '') => `
  <button class="map-row" data-map-at="${esc(at)}">
    <span class="mr-title">${esc(title)}</span>
    <span class="mr-side">${esc(side)}</span>
    ${about ? `<span class="mr-about">${esc(about)}</span>` : ''}
  </button>`;

function yearsOf(documents) {
  const years = documents.map((d) => d.year).filter(Boolean);
  if (years.length === 0) return '';
  const [first, last] = [Math.min(...years), Math.max(...years)];
  return first === last ? String(first) : `${first}–${last}`;
}
const howMany = (documents, ...more) =>
  [plural(documents.length, '{0} document', '{0} documents'), yearsOf(documents), ...more].filter(Boolean).join(' · ');

function findingsPage({ together, unlinked, places }) {
  const section = (title, about, { total, list }, draw) => {
    if (total === 0) return '';
    const rows = list.map(draw);
    return `
      <section class="map-findings">
        <h2>${title} <span class="count">${formatNumber(total)}</span></h2>
        <p class="search-summary">${about}</p>
        ${rows.slice(0, AT_FIRST).join('')}
        ${
          rows.length > AT_FIRST
            ? `<details class="map-more"><summary>${tr('See {0} more', formatNumber(rows.length - AT_FIRST))}</summary>
                 ${rows.slice(AT_FIRST).join('')}
                 ${total > list.length ? `<p class="search-summary">${tr('The first {0} are shown.', formatNumber(list.length))}</p>` : ''}
               </details>`
            : ''
        }
      </section>`;
  };

  const found = [
    section(
      tr('Together, and the tree does not say why'),
      tr('They share more than one document with no close kinship in the tree. A godfather or a witness is often family.'),
      together,
      (x) => row(
        `person:${x.people[0].id}`,
        listed(x.people.map((p) => p.name)),
        howMany(x.documents, x.doubtful ? tr('uncertain') : ''),
      ),
    ),
    section(
      tr('Documents that name your family and are linked to nobody'),
      tr('Their text names several people of the tree.'),
      unlinked,
      (x) => row(
        `document:${x.document.id}`, calm(x.document.title), beyondTitle(x.document), listed(x.people.map((p) => p.name)),
      ),
    ),
    section(
      tr('Where the tree does not place them'),
      tr('They are named in a document of a place where the tree has nothing of theirs.'),
      places,
      (x) => row(
        `person:${x.person.id}`, tr('{0}, in {1}', x.person.name, calm(x.place)), howMany(x.documents),
        listed(x.documents.map((d) => calm(d.title)), 2),
      ),
    ),
  ].join('');

  return `
    <div class="map-page">
      <div class="map-head"><h1>${tr('Map')}</h1>${searchBox()}</div>
      ${found || `<p>${tr('Nothing stands out yet. The more documents are transcribed or linked, the more there is to find.')}</p>`}
    </div>`;
}

/* ---------- From one person to another ---------- */

function pathPage({ from, to, kin, routes }) {
  const person = (p) => `<li class="mp-person"><button class="map-link" data-map-at="${esc(`person:${p.id}`)}">${esc(p.name)}</button></li>`;
  const step = (s) => {
    // One passage is enough when both are named in it.
    const [one, two] = s.ties.map((t) => t.excerpt);
    const names = (text, p) => text && fold(text).includes(fold(p.name.split(' ').slice(0, 2).join(' ')));
    const texts = names(one, s.to) ? [one] : names(two, s.from) ? [two] : [one, two].filter(Boolean);
    const doubtful = s.ties.some((t) => !t.linked && t.certainty === 'uncertain');
    return `
      <li class="mp-doc${doubtful ? ' doubtful' : ''}">
        <button class="map-link" data-doc="${esc(s.document.id)}" title="${tr('Open the document')}">${esc(calm(s.document.title))}</button>
        <small>${esc([beyondTitle(s.document), doubtful ? tr('uncertain') : ''].filter(Boolean).join(' · '))}</small>
        ${texts.map((t) => `<blockquote>${esc(t)}</blockquote>`).join('')}
      </li>
      ${person(s.to)}`;
  };
  return `
    <div class="map-page">
      <div class="map-head">
        <div>
          <button class="map-back" data-map-at="${esc(`person:${from.id}`)}">← ${esc(from.name)}</button>
          <h1>${tr('What ties {0} to {1}', esc(from.name), esc(to.name))}</h1>
        </div>
      </div>
      <p class="search-summary">${tr('In the tree: {0}.', (kin ? KIN[kin] : tr('No close kinship')).toLowerCase())}</p>
      ${
        routes.length === 0
          ? `<p>${tr('No chain of documents joins them, as far as is known.')}</p>`
          : routes
              .map(
                (steps, i) => `
            <section class="map-findings">
              <h2>${i === 0 ? tr('The shortest way') : tr('Another way')}
                <span class="count">${plural(steps.length, '{0} document', '{0} documents')}</span></h2>
              <ol class="map-path">${person(steps[0].from)}${steps.map(step).join('')}</ol>
            </section>`,
              )
              .join('')
      }
    </div>`;
}

/* ---------- Around something ---------- */

const styleOf = (l) => (!l.certainty ? 'place' : l.linked ? 'linked' : l.certainty === 'uncertain' ? 'uncertain' : 'deduced');

const TIES = {
  linked: tr('Linked by you'),
  deduced: tr('Deduced'),
  uncertain: tr('Deduced, uncertain'),
};
const seeLabel = () => (drawnAnyway ? tr('See the list') : tr('See the drawing'));

function aroundPage({ center, nodes, lines, check, left }, roles, whole) {
  const all = [center, ...nodes];
  const small = (n) =>
    n.kind === 'document'
      ? docLabel(n)
      : n.kind === 'place'
        ? tr('Place')
        : n.kin
          ? KIN[n.kin]
          : center.kind === 'person' && n.ring === 2
            ? tr('No close kinship')
            : tr('Person');

  const styles = new Set(lines.map(styleOf));
  const legend = Object.entries(TIES).filter(([style]) => styles.has(style));

  const node = (n) => {
    const stranger = center.kind === 'person' && n.kind === 'person' && n.ring === 2 && !n.kin;
    const at = esc(`${n.kind}:${n.id}`);
    // A document opens; anything else, and a document by its corner, goes to
    // the centre.
    const does = n.kind === 'document' ? `data-doc="${esc(n.id)}"` : `data-map-at="${at}"`;
    const tag = n.ring === 0 && n.kind !== 'document' ? 'div' : 'button';
    return `
      <div class="cmap-node ${n.kind}${n.ring === 0 ? ' center' : ''}${stranger ? ' stranger' : ''}" data-key="${esc(n.key)}">
        <${tag} class="cn-main" ${tag === 'button' ? does : ''}>
          <small>${esc(small(n))}${n.crowd ? ` · ${tr('names {0} people', formatNumber(n.crowd))}` : ''}</small>
          <span>${esc(n.kind === 'person' ? n.label : calm(n.label))}</span>
        </${tag}>
        ${
          n.kind === 'document' && n.ring > 0
            ? `<button class="cn-center" data-map-at="${at}" title="${tr('Put it at the centre')}" aria-label="${tr('Put it at the centre')}">◎</button>`
            : ''
        }
      </div>`;
  };
  const drawn = `
    <div class="cmap-view">
      <div class="cmap">
        <svg aria-hidden="true">
          ${lines.map((l, i) => `<g class="${styleOf(l)}" data-line="${i}"><path class="near"/><path class="ink"/></g>`).join('')}
        </svg>
        ${all.map(node).join('')}
      </div>
      <div class="cmap-zoom">
        <button data-map-zoom="out" title="${tr('Zoom out')}" aria-label="${tr('Zoom out')}">−</button>
        <button data-map-zoom="fit" title="${tr('Put everything back in its place')}"></button>
        <button data-map-zoom="in" title="${tr('Zoom in')}" aria-label="${tr('Zoom in')}">+</button>
      </div>
    </div>`;

  return `
    <div class="map-around${drawnAnyway ? ' drawn' : ''}">
    <div class="map-head">
      <div>
        <button class="map-back" data-go="map">${tr('← Where to look')}</button>
        <h1>${
          center.kind === 'document'
            ? `<button class="map-link" data-doc="${esc(center.id)}" title="${tr('Open the document')}">${esc(calm(center.label))}</button>`
            : esc(center.kind === 'person' ? center.label : calm(center.label))
        }</h1>
      </div>
      ${searchBox()}
    </div>
    ${
      nodes.length === 0
        ? `<p>${tr('No document names them, as far as is known.')}</p>`
        : `<p class="map-see"><button data-map-see>${seeLabel()}</button></p>
           ${drawn}
           ${outline({ center, nodes, lines })}
           <p class="map-legend">
             ${legend.map(([style, label]) => `<span class="${style}">${label}</span>`).join('')}
             <em class="cmap-hint">${tr('Drag to move · Wheel to zoom')}</em>
             <em class="cmap-hint touch">${tr('Drag to move · Pinch to zoom')}</em>
           </p>
           ${left.length > 0 || whole
             ? `<p><button data-map-whole="${whole ? '' : '1'}">${whole ? tr('Draw fewer') : tr('Draw them all')}</button></p>`
             : ''}
           ${notDrawn(left)}`
    }
    ${
      center.kind === 'person'
        ? `<div class="map-ask">${searchBox(`path:${center.id}~`, tr('What ties {0} to…?', center.label))}</div>`
        : ''
    }
    ${toCheck(center, check, roles)}
    </div>`;
}

/**
 * What the card says of a box or of a line: first what is known already, and
 * then what has to be asked for.
 */
function aboutOf(what, { center, nodes, lines }) {
  const title = (n) => esc(n.kind === 'person' ? n.label : calm(n.label));
  const tie = (l) =>
    l?.certainty
      ? `${l.excerpt ? `<blockquote>${esc(l.excerpt)}</blockquote>` : ''}
         <p>${l.linked ? tr('Linked by you') : `${esc(tr(l.certainty))}: ${esc(explain(l.why))}`}</p>`
      : '';

  if (!what.key) {
    const [from, to] = [what.from, what.to].map((k) => [center, ...nodes].find((n) => n.key === k));
    return [`<strong>${title(from)} — ${title(to)}</strong>${tie(what)}`];
  }

  const own = tie(lines.find((l) => l.from === center.key && l.to === what.key));
  if (what.kind === 'document') {
    const facts = [docLabel(what), what.place && calm(what.place)].filter(Boolean).join(' · ');
    return [`
      ${what.thumbnail ? `<img src="/thumb/${esc(what.thumbnail)}" alt="">` : ''}
      <strong>${title(what)}</strong>
      <p>${esc(facts)}</p>
      ${what.abstract ? `<p class="mc-abstract">${esc(what.abstract)}</p>` : ''}
      ${what.names?.length ? `<p><b>${tr('Names')}</b> ${esc(listed(what.names, 8))}</p>` : ''}
      ${own}`];
  }
  const inAll = `<p>${plural(what.documents, 'In {0} document of the archive', 'In {0} documents of the archive')}</p>`;
  const first = `<strong>${title(what)}</strong>${inAll}${own}`;
  if (what.kind === 'place' || what.id.startsWith('#')) return [first];
  return [
    first,
    fetchJson(`/api/gramps/person/${encodeURIComponent(what.id)}/portrait`).then((portrait) =>
      portraitLines({ gramps_id: what.id, portrait })),
  ];
}

/**
 * The same map in words, for where five columns do not fit: what is next to
 * the centre, and under each, what is beyond it. Each name is underlined as
 * its line would be drawn.
 */
function outline({ center, nodes, lines }) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const link = (n, line) => {
    const stranger = center.kind === 'person' && n.kind === 'person' && !n.kin;
    const tie = line && TIES[styleOf(line)];
    return `<button class="map-link${stranger ? ' stranger' : ''}${tie ? ` tie ${styleOf(line)}` : ''}" ${tie ? `title="${esc(tie)}"` : ''} ${
      n.kind === 'document' ? `data-doc="${esc(n.id)}"` : `data-map-at="${esc(`${n.kind}:${n.id}`)}"`
    }>${esc(n.kind === 'person' ? n.label : calm(n.label))}</button>`;
  };
  return `<ul class="cmap-outline">${nodes
    .filter((n) => n.ring === 1)
    .map((n) => {
      const beyond = lines.filter((l) => l.from === n.key).map((l) => link(byKey.get(l.to), l));
      return `<li>${link(n, lines.find((l) => l.from === center.key && l.to === n.key))}
        <small>${n.kind === 'document' ? esc(beyondTitle({ ...n, title: n.label })) : ''}</small>
        ${beyond.length ? `<div>${beyond.join(', ')}</div>` : ''}</li>`;
    })
    .join('')}</ul>`;
}

/** What did not fit in the drawing: how many of each, and which. */
function notDrawn(left) {
  const kinds = [
    ['document', tr('Documents'), '{0} document', '{0} documents'],
    ['person', tr('People'), '{0} person', '{0} people'],
    ['place', tr('Places'), '{0} place', '{0} places'],
  ]
    .map(([kind, title, one, many]) => ({ title, one, many, list: left.filter((x) => x.kind === kind) }))
    .filter((k) => k.list.length > 0);
  if (kinds.length === 0) return '';

  // A row each, by name: what is looked for in a long list is found by it.
  const shownAs = (x) => (x.kind === 'person' ? x.label : calm(x.label));
  const line = (x) => `<li><button class="map-row" ${
    x.kind === 'document' ? `data-doc="${esc(x.id)}"` : `data-map-at="${esc(`${x.kind}:${x.id}`)}"`
  }>
      <span class="mr-title">${esc(shownAs(x))}</span>
      <span class="mr-side">${esc(x.kind === 'document'
        ? [RECORD_TYPES[x.type === 'unknown' ? null : x.type], x.year].filter(Boolean).join(' · ')
        : plural(x.documents, '{0} document', '{0} documents'))}</span>
    </button></li>`;
  const byName = (a, b) => shownAs(a).localeCompare(shownAs(b), locale);
  return `
    <details class="map-left">
      <summary>${tr('Not drawn: {0}.', inWords.format(kinds.map((k) => plural(k.list.length, k.one, k.many))))}</summary>
      ${kinds.map((k) => `
        <details class="map-kind">
          <summary>${k.title} <span class="count">${formatNumber(k.list.length)}</span></summary>
          <ul>${k.list.sort(byName).map(line).join('')}</ul>
        </details>`).join('')}
    </details>`;
}

/** A text with that name in bold: two or more of its words in a row. */
function marked(text, name) {
  const theirs = new Set(fold(name).match(/\p{L}+/gu));
  const words = [...text.matchAll(/\p{L}[\p{L}\p{M}]*/gu)];
  const runs = [];
  let run = [];
  const close = () => {
    if (run.length > 1) runs.push([run[0].index, run.at(-1).index + run.at(-1)[0].length]);
    run = [];
  };
  for (const w of words) {
    const word = fold(w[0]);
    // 'de', 'la', 'y' may part the words of a name, written or not in the tree.
    if (theirs.has(word) && word.length > 2) run.push(w);
    else if (!/^(de|del|la|las|los|y|i)$/.test(word)) close();
  }
  close();

  let out = '';
  let at = 0;
  for (const [from, to] of runs) {
    out += `${esc(text.slice(at, from))}<strong>${esc(text.slice(from, to))}</strong>`;
    at = to;
  }
  return out + esc(text.slice(at));
}

/** What was deduced about the centre: why, and whether it is so. */
function toCheck(center, pending, roles) {
  const back = ruledOut
    ? `<p class="map-undo">${tr('Ruled out: {0}.', esc(ruledOut.name))}
         <button data-map-undo>${tr('Undo')}</button></p>`
    : '';
  if (pending.length === 0) return back;

  return `
    <section class="map-findings">
      <h2>${tr('To check')} <span class="count">${formatNumber(pending.length)}</span></h2>
      ${back}
      <ul>${pending
        .map((l) => {
          const other = l.node;
          const [person, doc] = center.kind === 'person' ? [center, other] : [other, center];
          const label = other.kind === 'person' ? other.label : calm(other.label);
          const known = roles.includes(l.role);
          return `<li class="map-check" data-map-person="${esc(person.id)}" data-map-document="${esc(doc.id)}" data-name="${esc(person.label)}">
            <div>
              <button class="map-link" ${other.kind === 'document' ? `data-doc="${esc(other.id)}" title="${tr('Open the document')}"` : `data-map-at="${esc(`person:${other.id}`)}"`}>${other.kind === 'person' ? `<strong>${esc(label)}</strong>` : marked(label, person.label)}</button>
              ${l.excerpt ? `<blockquote>${marked(l.excerpt, person.label)}</blockquote>` : ''}
              <div class="map-why">${esc(tr(l.certainty))}: ${esc(explain(l.why))}</div>
            </div>
            <div class="map-decide">
              <select data-map-role aria-label="${tr('Link as…')}">
                <option value="">${tr('Link as…')}</option>
                ${roles.map((r) => `<option value="${esc(r)}"${r === l.role ? ' selected' : ''}>${esc(roleLabel(r))}</option>`).join('')}
              </select>
              <button data-map-accept${known ? '' : ' hidden'}>${tr('Link')}</button>
              <button class="map-no" data-map-reject>${tr('It is not them')}</button>
              <span class="form-status" role="status"></span>
            </div>
          </li>`;
        })
        .join('')}</ul>
    </section>`;
}

/* ---------- What is done on it ---------- */

/** Saves a decision and draws the map again, now with it. */
async function decide(button, send) {
  const said = button.closest('li, .map-undo')?.querySelector('.form-status');
  button.disabled = true;
  try {
    await send();
    const read = main.scrollTop;
    await showMap();
    main.scrollTop = read;
    void renderBrowser();
  } catch (e) {
    button.disabled = false;
    if (said) {
      said.textContent = e.message;
      said.className = 'form-status error';
    }
  }
}

document.addEventListener('click', (e) => {
  const to = e.target.closest('[data-map-at]');
  if (to) {
    ruledOut = null;
    goTo('map', { at: to.dataset.mapAt });
    main.scrollTo({ top: 0 });
    return;
  }

  const see = e.target.closest('[data-map-see]');
  if (see) {
    drawnAnyway = !drawnAnyway;
    see.closest('.map-around').classList.toggle('drawn', drawnAnyway);
    see.textContent = seeLabel();
    return;
  }

  const more = e.target.closest('[data-map-whole]');
  if (more) {
    whole = more.dataset.mapWhole ? state.mapAt : null;
    const read = main.scrollTop;
    void showMap().then(() => {
      main.scrollTop = read;
    });
    return;
  }

  const undo = e.target.closest('[data-map-undo]');
  if (undo && ruledOut) {
    const { document: doc, id } = ruledOut;
    void decide(undo, async () => {
      await sendJson('POST', '/api/matches/reject', { document: doc, gramps_ids: [id], undo: true });
      ruledOut = null;
    });
    return;
  }

  const button = e.target.closest('[data-map-accept], [data-map-reject]');
  if (!button) return;
  const row = button.closest('[data-map-person]');
  const [id, doc, name] = [row.dataset.mapPerson, Number(row.dataset.mapDocument), row.dataset.name];
  if (button.matches('[data-map-reject]')) {
    void decide(button, async () => {
      await sendJson('POST', '/api/matches/reject', { document: doc, gramps_ids: [id] });
      ruledOut = { document: doc, id, name };
    });
    return;
  }
  const role = row.querySelector('[data-map-role]').value;
  void decide(button, async () => {
    await sendJson('POST', '/api/matches/accept', {
      links: [{ document: doc, gramps_id: id, name, role, certainty: 'certain' }],
    });
    ruledOut = null;
  });
});

// Only the role the People screen would give comes chosen. Any other is asked for
// and never assumed: «other» would count as holding the person's own record in
// «What is missing».
document.addEventListener('change', (e) => {
  const role = e.target.closest('[data-map-role]');
  if (role) role.closest('.map-decide').querySelector('[data-map-accept]').hidden = !role.value;
});

let waiting = null;
document.addEventListener('input', (e) => {
  const field = e.target.closest('[data-map-find]');
  if (!field) return;
  clearTimeout(waiting);
  const text = field.value.trim();
  waiting = setTimeout(async () => {
    const people = text.length < 2
      ? []
      : await fetchJson(`/api/gramps/people?q=${encodeURIComponent(text)}`).catch(() => []);
    if (!field.isConnected || field.value.trim() !== text) return;
    field.nextElementSibling.innerHTML = people
      .map((p) => {
        const name = [p.name, p.surname].filter(Boolean).join(' ') || p.gramps_id;
        return `<button data-map-at="${esc(field.dataset.mapFind + p.gramps_id)}"><span>${esc(name)}</span>
                  <small>${esc(p.dates ?? '')} ${esc(p.gramps_id)}</small></button>`;
      })
      .join('');
  }, 200);
});
