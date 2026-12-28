/** The map: how documents, people and places hold together. */

import { formatNumber, plural, tr } from './i18n.js';
import { esc, fetchJson, sendJson } from './common.js';
import { main, RECORD_TYPES, state } from './state.js';
import { goTo, renderBrowser, roleLabel } from './app.js';
import { explain } from './people.js';
import { BOX, COLUMNS, curve, layout } from './map-layout.js';

const KIN = {
  parent: tr('Father or mother'),
  child: tr('Son or daughter'),
  spouse: tr('Spouse'),
  sibling: tr('Brother or sister'),
  close: tr('Close family'),
};

/** The last one ruled out, to be able to take it back. */
let ruledOut = null;
let drawing = 0;

export async function showMap() {
  const turn = ++drawing;
  const at = state.mapAt;
  main.innerHTML = `<p class="loading">${tr('Looking for connections… The first time, a large archive takes a few seconds.')}</p>`;

  let data;
  let roles = [];
  try {
    if (at) {
      const [, kind, id] = /^(\w+):(.*)$/s.exec(at) ?? [];
      const params = new URLSearchParams(kind ? { [kind]: id } : {});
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
  main.innerHTML = at ? aroundPage(data, roles) : findingsPage(data);
  // On a phone the drawing is wider than the screen: the centre comes first.
  const scroll = main.querySelector('.cmap-scroll');
  if (scroll) scroll.scrollLeft = (scroll.scrollWidth - scroll.clientWidth) / 2;
}

const searchBox = () => `
  <div class="map-search">
    <input id="map-q" type="search" autocomplete="off" placeholder="${tr('Put someone of the tree at the centre…')}"
           aria-label="${tr('Put someone of the tree at the centre…')}">
    <div id="map-found"></div>
  </div>`;

/* ---------- Where to look ---------- */

const chip = (kind, id, label, title = '') =>
  `<button class="map-chip ${kind}" data-map-at="${esc(`${kind}:${id}`)}"${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</button>`;
const personChip = (p) => chip('person', p.id, p.name);
const docLabel = (d) => [RECORD_TYPES[d.type] ?? RECORD_TYPES.unknown, d.year].filter(Boolean).join(' · ');
const docChip = (d) => chip('document', d.id, d.title, docLabel(d));

function findingsPage({ together, unlinked, places }) {
  const section = (title, about, { total, list }, row) =>
    total === 0
      ? ''
      : `<section class="map-findings">
           <h2>${title} <span class="count">${formatNumber(total)}</span></h2>
           <p class="search-summary">${about}</p>
           <ul>${list.map((x) => `<li>${row(x)}</li>`).join('')}</ul>
           ${total > list.length ? `<p class="search-summary">${tr('The first {0} are shown.', formatNumber(list.length))}</p>` : ''}
         </section>`;

  const found = [
    section(
      tr('Together, and the tree does not say why'),
      tr('They appear in the same documents more than once, and the tree ties some of them by no close kinship. A godfather, a witness or a neighbour is often family.'),
      together,
      (x) => `${x.people.map(personChip).join(' ')}
        <div class="map-in">${plural(x.documents.length, 'In {0} document:', 'In {0} documents:')}
          ${x.documents.map(docChip).join(' ')}
          ${x.doubtful ? `<span class="tag" title="${tr('There were no dates to check the names against: they may be namesakes.')}">${tr('uncertain')}</span>` : ''}</div>`,
    ),
    section(
      tr('Documents that name your family and are linked to nobody'),
      tr('Their text names several people of the tree.'),
      unlinked,
      (x) => `${docChip(x.document)}
        <div class="map-in">${plural(x.people.length, 'Names {0} person:', 'Names {0} people:')} ${x.people.map(personChip).join(' ')}</div>`,
    ),
    section(
      tr('Where the tree does not place them'),
      tr('They are named in a document of a place where the tree has nothing of theirs.'),
      places,
      (x) => `${personChip(x.person)} ${tr('in')} ${chip('place', x.place, x.place)}
        <div class="map-in">${x.documents.map(docChip).join(' ')}</div>`,
    ),
  ].join('');

  return `
    <div class="map-head"><h1>${tr('Map')}</h1>${searchBox()}</div>
    <p class="search-summary">${tr('What the documents connect and may be worth a look. Click anything to see what is around it.')}</p>
    ${found || `<p>${tr('Nothing stands out yet. The more documents are transcribed or linked, the more there is to find.')}</p>`}`;
}

/* ---------- Around something ---------- */

const styleOf = (l) => (!l.certainty ? 'place' : l.linked ? 'linked' : l.certainty === 'uncertain' ? 'uncertain' : 'deduced');

function aroundPage({ center, nodes, lines, more }, roles) {
  const all = [center, ...nodes];
  const { height, at } = layout(all, lines);
  const pct = (n) => COLUMNS[at.get(n.key).column];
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
  const legend = [
    ['linked', tr('Linked by you')],
    ['deduced', tr('Deduced')],
    ['uncertain', tr('Deduced, uncertain')],
  ].filter(([style]) => styles.has(style));

  const drawn = `
    <div class="cmap-scroll">
      <div class="cmap" style="height:${height}px">
        <svg viewBox="0 0 100 ${height}" preserveAspectRatio="none" aria-hidden="true">
          ${lines
            .map((l) => `<path class="${styleOf(l)}" data-from="${esc(l.from)}" data-to="${esc(l.to)}"
                               d="${curve(at.get(l.from), at.get(l.to))}"/>`)
            .join('')}
        </svg>
        ${all
          .map((n) => {
            const [left, width] = pct(n);
            const stranger = center.kind === 'person' && n.kind === 'person' && n.ring === 2 && !n.kin;
            const box = `style="left:${left}%;width:${width}%;top:${at.get(n.key).top}px;height:${BOX}px" data-key="${esc(n.key)}"`;
            const inside = `<small>${esc(small(n))}${
              n.crowd ? ` · ${tr('names {0} people', formatNumber(n.crowd))}` : ''
            }</small><span>${esc(n.label)}</span>`;
            return n.ring === 0
              ? `<div class="cmap-node center ${n.kind}" ${box} title="${esc(n.label)}">${inside}</div>`
              : `<button class="cmap-node ${n.kind}${stranger ? ' stranger' : ''}" ${box} title="${esc(n.label)}"
                         data-map-at="${esc(`${n.kind}:${n.id}`)}">${inside}</button>`;
          })
          .join('')}
      </div>
    </div>`;

  return `
    <div class="map-head">
      <div>
        <button class="map-back" data-go="map">${tr('← Where to look')}</button>
        <h1>${esc(center.label)}</h1>
      </div>
      ${searchBox()}
    </div>
    ${center.kind === 'document' ? `<p><button data-doc="${esc(center.id)}">${tr('Open the document')}</button></p>` : ''}
    ${
      nodes.length === 0
        ? `<p>${tr('No document names them, as far as is known.')}</p>`
        : `${drawn}
           <p class="map-legend">
             ${legend.map(([style, label]) => `<span class="${style}">${label}</span>`).join('')}
             ${more > 0 ? `<em>${plural(more, '{0} more is not drawn.', '{0} more are not drawn.')}</em>` : ''}
           </p>`
    }
    ${toCheck({ center, nodes, lines }, roles)}`;
}

/** What was deduced about the centre: why, and whether it is so. */
function toCheck({ center, nodes, lines }, roles) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const pending = lines.filter((l) => l.from === center.key && l.why);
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
          const other = byKey.get(l.to);
          const [person, doc] = center.kind === 'person' ? [center, other] : [other, center];
          return `<li data-map-person="${esc(person.id)}" data-map-document="${esc(doc.id)}" data-name="${esc(person.label)}">
            ${chip(other.kind, other.id, other.label)}
            <span class="tag cert-${esc(l.certainty)}">${esc(tr(l.certainty))}</span>
            ${l.excerpt ? `<blockquote>${esc(l.excerpt)}</blockquote>` : ''}
            <div class="map-why">${esc(explain(l.why))}</div>
            <div class="map-decide">
              <select data-map-role aria-label="${tr('In what role?')}">
                <option value="">${tr('In what role?')}</option>
                ${roles.map((r) => `<option value="${esc(r)}">${esc(roleLabel(r))}</option>`).join('')}
              </select>
              <button data-map-accept disabled>${tr('It is them: link')}</button>
              <button data-map-reject>${tr('It is not them')}</button>
              <button data-doc="${esc(doc.id)}">${tr('Open the document')}</button>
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
    await showMap();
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

// The role is asked for and never assumed: «other» would count as holding the
// person's own record in «What is missing».
document.addEventListener('change', (e) => {
  const role = e.target.closest('[data-map-role]');
  if (role) role.closest('.map-decide').querySelector('[data-map-accept]').disabled = !role.value;
});

/** Follows with the eye what something is connected with. */
function light(node) {
  const map = main.querySelector('.cmap');
  if (!map) return;
  map.classList.toggle('lit', !!node);
  const near = new Set(node ? [node.dataset.key] : []);
  for (const line of map.querySelectorAll('path')) {
    const { from, to } = line.dataset;
    const on = !!node && [from, to].includes(node.dataset.key);
    line.classList.toggle('on', on);
    if (on) near.add(from).add(to);
  }
  for (const n of map.querySelectorAll('.cmap-node')) n.classList.toggle('on', near.has(n.dataset.key));
}
for (const event of ['mouseover', 'focusin']) {
  main.addEventListener(event, (e) => light(e.target.closest?.('.cmap-node')));
}
main.addEventListener('mouseleave', () => light(null));

let waiting = null;
document.addEventListener('input', (e) => {
  if (e.target.id !== 'map-q') return;
  clearTimeout(waiting);
  const text = e.target.value.trim();
  waiting = setTimeout(async () => {
    const people = text.length < 2
      ? []
      : await fetchJson(`/api/gramps/people?q=${encodeURIComponent(text)}`).catch(() => []);
    const box = document.getElementById('map-found');
    if (!box || document.getElementById('map-q').value.trim() !== text) return;
    box.innerHTML = people
      .map((p) => {
        const name = [p.name, p.surname].filter(Boolean).join(' ') || p.gramps_id;
        return `<button data-map-at="${esc(`person:${p.gramps_id}`)}"><span>${esc(name)}</span>
                  <small>${esc(p.dates ?? '')} ${esc(p.gramps_id)}</small></button>`;
      })
      .join('');
  }, 200);
});
