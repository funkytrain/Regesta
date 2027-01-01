/** The classification scheme. */

import { formatNumber, plural, tr } from './i18n.js';
import { esc, fetchJson, noteSaving, wrong } from './common.js';
import { main, state } from './state.js';
import { saveLater, saveNow } from './autosave.js';
import { clearFilters, goTo, renderBrowser } from './app.js';

const NIVELES = [
  ['fonds', tr('Fonds')],
  ['section', tr('Section')],
  ['subsection', tr('Subsection')],
  ['series', tr('Series')],
  ['subseries', tr('Subseries')],
  ['item', tr('Item')],
  ['grouping', tr('Grouping')],
];

const levelName = (n) => (NIVELES.find(([v]) => v === n) ?? [n, n])[1];

/** The units of the scheme as options of a drop-down list, indented by depth. */
export function unitOptions(nodes, chosen) {
  const under = (parent, depth) =>
    nodes
      .filter((n) => (n.parent_id ?? null) === parent)
      .map(
        (n) =>
          `<option value="${n.id}"${String(n.id) === String(chosen) ? ' selected' : ''}>${'\u2003'.repeat(depth)}${esc(n.title)}</option>${under(n.id, depth + 1)}`,
      )
      .join('');
  return under(null, 0);
}

/** What the scheme has open and selected, across repaints. */
const scheme = { nodes: [], expanded: new Set(), chosen: null };

export async function showClassification() {
  main.innerHTML = `<p class="loading">${tr('Loading…')}</p>`;
  scheme.nodes = await fetchJson('/api/classification');

  // The roots are expanded the first time: a fully collapsed scheme looks
  // empty, and a fully expanded one cannot be read.
  if (scheme.expanded.size === 0) {
    for (const n of scheme.nodes.filter((x) => x.parent_id === null)) scheme.expanded.add(n.id);
  }

  main.innerHTML = `
    <div class="scheme-head">
      <h1>${tr('Classification scheme')}</h1>
      <div class="scheme-head-actions">
        <button id="scheme-clean-empty" class="minor-button" hidden></button>
        <button id="scheme-new-fonds" class="minor-button">${tr('+ New fonds')}</button>
      </div>
    </div>
    <p class="search-summary">
      ${tr(`Seeded from your folders, but yours from here on: create the
      fonds and series your archive really has, and hang the documents off them:
      tick them in any list, press <strong>Edit selected</strong> and choose their
      place in the scheme.`)}
    </p>
    <div class="scheme-two">
      <div class="scheme-tree" id="scheme-tree"></div>
      <aside class="scheme-record" id="scheme-record"></aside>
    </div>`;

  renderClassificationTree();
  if (scheme.chosen) void openUnit(scheme.chosen);
}

function renderClassificationTree() {
  const clean = document.getElementById('scheme-clean-empty');
  if (clean) {
    const empty = scheme.nodes.filter((n) => n.empty);
    clean.hidden = empty.length === 0;
    if (empty.length > 0) {
      clean.textContent = plural(
        empty.length,
        'Delete {0} empty unit',
        'Delete {0} empty units',
      );
    }
  }

  const box = document.getElementById('scheme-tree');
  if (!box) return;

  const porPadre = new Map();
  for (const n of scheme.nodes) {
    const k = n.parent_id ?? 0;
    if (!porPadre.has(k)) porPadre.set(k, []);
    porPadre.get(k).push(n);
  }

  const render = (padre) => {
    const hijos = porPadre.get(padre) ?? [];
    if (!hijos.length) return '';

    return `<ul class="tree">${hijos
      .map((n) => {
        const tieneHijos = (porPadre.get(n.id) ?? []).length > 0;
        const open = scheme.expanded.has(n.id);
        return `<li>
          <div class="scheme-row${scheme.chosen === n.id ? ' elegida' : ''}">
            <button class="scheme-caret${tieneHijos ? '' : ' vacio'}"
                    data-collapse-unit="${n.id}"
                    aria-expanded="${open}"
                    ${tieneHijos ? '' : 'tabindex="-1" aria-hidden="true"'}>
              ${tieneHijos ? (open ? '▾' : '▸') : ''}
            </button>
            <button class="node" data-open-unit="${n.id}">
              <span class="nivel">${esc(levelName(n.level))}</span>
              <span>${esc(n.title)}</span>
              ${n.reference_code ? `<span class="scheme-ref">${esc(n.reference_code)}</span>` : ''}
              ${n.documents ? `<span class="count">${formatNumber(n.documents)}</span>` : ''}
            </button>
          </div>
          ${open ? render(n.id) : ''}
        </li>`;
      })
      .join('')}</ul>`;
  };

  box.innerHTML = render(0) || `<p class="loading">${tr('The scheme is empty. Create a fonds to begin.')}</p>`;
}

/** ISAD(G) record of a unit, with whatever hangs from it. */
async function openUnit(id) {
  scheme.chosen = id;
  renderClassificationTree();

  const record = document.getElementById('scheme-record');
  if (!record) return;
  record.innerHTML = `<p class="loading">${tr('Loading…')}</p>`;

  let u;
  try {
    await saveNow();
    u = await fetchJson(`/api/unit/${id}`);
  } catch {
    record.innerHTML = `<p>${tr('That unit could not be loaded.')}</p>`;
    return;
  }

  const field = (k, tag, extra = '') => `
    <label class="field">
      <span>${esc(tag)}</span>
      <input data-unit-field="${k}" value="${esc(u[k] ?? '')}" ${extra}>
    </label>`;

  const area = (k, tag, lines = 3) => `
    <label class="field">
      <span>${esc(tag)}</span>
      <textarea data-unit-field="${k}" rows="${lines}">${esc(u[k] ?? '')}</textarea>
    </label>`;

  // Moving: any unit except itself and its own descendants, which would
  // leave a branch hanging off itself.
  const descendencia = new Set([id]);
  let crecio = true;
  while (crecio) {
    crecio = false;
    for (const n of scheme.nodes) {
      if (n.parent_id !== null && descendencia.has(n.parent_id) && !descendencia.has(n.id)) {
        descendencia.add(n.id);
        crecio = true;
      }
    }
  }
  const posiblesPadres = scheme.nodes.filter((n) => !descendencia.has(n.id));

  record.innerHTML = `
    <button type="button" class="scheme-close" id="scheme-close" aria-label="${tr('Close')}">✕</button>
    <div class="breadcrumbs">${(u.path_to_root ?? []).map((c) => esc(c.title)).join(' › ')}</div>
    <p class="form-status" id="unit-state" role="status"></p>

    <form class="record-form" id="form-unit" data-unit-record="${u.id}">
      ${field('title', tr('Title'))}

      <label class="field">
        <span>${tr('Level of description')}</span>
        <select data-unit-field="level">
          ${NIVELES.map(
            ([v, t]) => `<option value="${v}"${v === u.level ? ' selected' : ''}>${t}</option>`,
          ).join('')}
        </select>
      </label>

      ${field('reference_code', tr('Reference code'), 'placeholder="PR/StM/B"')}

      <div class="field-pair">
        ${field('start_date', tr('Start date'), 'placeholder="1552"')}
        ${field('end_date', tr('End date'), 'placeholder="1991"')}
      </div>

      ${field('extent', tr('Extent'), `placeholder="${tr('1 volume, 240 fols.')}"`)}
      ${field('creator', tr('Creator'), `placeholder="${tr('Parish of St Mary')}"`)}
      ${area('scope_content', tr('Scope and content'), 3)}

      <details class="advanced-field">
        <summary>${tr('Context, access and condition')}</summary>
        ${area('admin_history', tr('Administrative history'), 3)}
        ${field('access', tr('Conditions of access'))}
        ${field('medium', tr('Medium'))}
        ${field('condition', tr('Condition'))}
      </details>

      ${area('notes', tr('Notes'), 2)}

      <label class="field">
        <span>${tr('Hangs from')}</span>
        <select id="unit-parent">
          <option value="">${tr('- root of the scheme -')}</option>
          ${posiblesPadres
            .map(
              (n) =>
                `<option value="${n.id}"${n.id === u.parent_id ? ' selected' : ''}>${esc(n.title)}</option>`,
            )
            .join('')}
        </select>
      </label>
    </form>

    <div class="scheme-actions">
      <button class="minor-button" data-create-child="${u.id}">${tr('+ Unit inside')}</button>
      <button class="minor-button" data-view-unit-docs="${u.id}">
        ${tr('View its {0} documents', formatNumber(u.documents))}
      </button>
      <button class="minor-button peligro" data-remove-unit="${u.id}">${tr('Delete')}</button>
    </div>

    <p class="adjustments-note">
      ${tr(`Deleting a unit never deletes documents: whatever hangs from it moves up
      to the level above.`)}
    </p>`;
}

/** Saves a unit field shortly after typing stops. */
function saveUnitField(id, field, value) {
  const note = (error) => {
    const form = document.getElementById('form-unit');
    if (Number(form?.dataset.unitRecord) === id) {
      noteSaving(document.getElementById('unit-state'), error);
    }
  };

  saveLater(`/api/unit/${id}`, field, value, {
    saved: async () => {
      note();
      // The tree shows title, level and reference code, and any descriptive
      // field takes the unit out of the empty ones that can be cleaned up.
      scheme.nodes = await fetchJson('/api/classification').catch(() => scheme.nodes);
      if (state.section === 'classification') renderClassificationTree();
    },
    failed: note,
  });
}

/** Closes the side panel and clears the selection in the tree. */
function closeSchemeRecord() {
  scheme.chosen = null;
  const record = document.getElementById('scheme-record');
  if (record) record.innerHTML = '';
  renderClassificationTree();
}

/** Creation form inside the side panel, with no browser dialogs. */
function askUnitTitle(parentId) {
  const record = document.getElementById('scheme-record');
  if (!record) return;

  record.innerHTML = `
    <form class="record-form" id="form-new-unit">
      <label class="field">
        <span>${parentId ? tr('Title of the new unit') : tr('Title of the new fonds')}</span>
        <input id="new-unit-title" autocomplete="off" required>
      </label>
      <p class="form-status error" id="new-unit-error"></p>
      <div class="scheme-actions">
        <button type="submit" class="minor-button">${tr('Create')}</button>
        <button type="button" class="minor-button" id="new-unit-cancel">${tr('Cancel')}</button>
      </div>
    </form>`;

  const form = document.getElementById('form-new-unit');
  const input = document.getElementById('new-unit-title');
  const cancel = () => {
    if (parentId) void openUnit(parentId);
    else closeSchemeRecord();
  };

  input.focus();
  document.getElementById('new-unit-cancel').addEventListener('click', cancel);
  form.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') cancel();
  });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = input.value.trim();
    if (title) void createUnit(parentId, title);
  });
}

async function createUnit(parentId, title) {
  // The default level follows the parent's: inside a fonds usually comes a
  // section, and inside a section a series.
  const padre = scheme.nodes.find((n) => n.id === parentId);
  const fallback = !padre
    ? 'fonds'
    : padre.level === 'fonds'
      ? 'section'
      : padre.level === 'section'
        ? 'series'
        : padre.level === 'series'
          ? 'subseries'
          : 'item';

  try {
    const r = await fetch('/api/unit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: title.trim(), level: fallback, parent_id: parentId ?? null }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(wrong(d) ?? tr('it was not created'));

    if (parentId) scheme.expanded.add(parentId);
    scheme.chosen = d.id;
    scheme.nodes = await fetchJson('/api/classification');
    renderClassificationTree();
    await openUnit(d.id);
    void renderBrowser();
  } catch (e) {
    const notice = document.getElementById('new-unit-error');
    if (notice) notice.textContent = tr('Could not create it: {0}', e.message);
    else alert(tr('Could not create it: {0}', e.message));
  }
}

// Scheme actions.
document.addEventListener('click', async (e) => {
  const plegar = e.target.closest('[data-collapse-unit]');
  if (plegar) {
    const id = Number(plegar.dataset.collapseUnit);
    if (scheme.expanded.has(id)) scheme.expanded.delete(id);
    else scheme.expanded.add(id);
    renderClassificationTree();
    return;
  }

  const open = e.target.closest('[data-open-unit]');
  if (open) {
    const id = Number(open.dataset.openUnit);
    // Clicking the open unit again closes the panel.
    if (scheme.chosen === id && document.querySelector('#form-unit')) closeSchemeRecord();
    else await openUnit(id);
    return;
  }

  if (e.target.closest('#scheme-close')) {
    closeSchemeRecord();
    return;
  }

  if (e.target.closest('#scheme-new-fonds')) {
    askUnitTitle(null);
    return;
  }

  if (e.target.closest('#scheme-clean-empty')) {
    await saveNow();
    scheme.nodes = await fetchJson('/api/classification');
    const empty = scheme.nodes.filter((n) => n.empty);
    if (empty.length === 0) {
      renderClassificationTree();
      return;
    }

    const question =
      empty.length === 1
        ? tr(
            'Delete "{0}" from the scheme?\n\nIt holds no documents and no description.',
            empty[0].title,
          )
        : tr(
            'Delete {0} empty units with no description from the scheme?\n\nUnits with documents or ISAD(G) fields filled in are kept.',
            formatNumber(empty.length),
          );
    if (!confirm(question)) return;

    try {
      const r = await fetch('/api/classification/empty', { method: 'DELETE' });
      const d = await r.json();
      if (!r.ok) throw new Error(wrong(d) ?? tr('it was not deleted'));

      scheme.nodes = await fetchJson('/api/classification');
      if (scheme.chosen !== null && !scheme.nodes.some((n) => n.id === scheme.chosen)) {
        closeSchemeRecord();
      } else {
        renderClassificationTree();
      }
      void renderBrowser();
    } catch (err) {
      alert(tr('Could not remove it: {0}', err.message));
    }
    return;
  }

  const hija = e.target.closest('[data-create-child]');
  if (hija) {
    askUnitTitle(Number(hija.dataset.createChild));
    return;
  }

  const verDocs = e.target.closest('[data-view-unit-docs]');
  if (verDocs) {
    const id = Number(verDocs.dataset.viewUnitDocs);
    clearFilters();
    state.unit = String(id);
    goTo('search');
    void renderBrowser();
    return;
  }

  const remove = e.target.closest('[data-remove-unit]');
  if (remove) {
    const id = Number(remove.dataset.removeUnit);
    const n = scheme.nodes.find((x) => x.id === id);
    if (
      !confirm(
        tr(
          'Delete "{0}" from the scheme?\n\nThe documents and units hanging from it are not deleted:\nthey move up a level.',
          n?.title ?? tr('this unit'),
        ),
      )
    ) {
      return;
    }

    try {
      const r = await fetch(`/api/unit/${id}`, { method: 'DELETE' });
      const d = await r.json();
      if (!r.ok) throw new Error(wrong(d) ?? tr('it was not deleted'));

      scheme.chosen = null;
      scheme.nodes = await fetchJson('/api/classification');
      renderClassificationTree();
      const record = document.getElementById('scheme-record');
      if (record) record.innerHTML = '';
      void renderBrowser();
    } catch (err) {
      alert(tr('Could not remove it: {0}', err.message));
    }
  }
});

// Automatic saving of the unit record.
document.addEventListener('input', (e) => {
  const field = e.target.closest('[data-unit-field]');
  const form = field?.closest('#form-unit');
  if (!form) return;
  saveUnitField(Number(form.dataset.unitRecord), field.dataset.unitField, field.value);
});

document.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-unit-field]');
  if (sel) {
    const form = sel.closest('#form-unit');
    if (form) saveUnitField(Number(form.dataset.unitRecord), sel.dataset.unitField, sel.value);
    return;
  }

  // Move the unit to another point of the scheme.
  const padre = e.target.closest('#unit-parent');
  if (!padre) return;

  const form = padre.closest('.scheme-record')?.querySelector('#form-unit');
  if (!form) return;
  const id = Number(form.dataset.unitRecord);
  const notice = document.getElementById('unit-state');

  try {
    const r = await fetch(`/api/unit/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parent_id: padre.value === '' ? null : Number(padre.value) }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(wrong(d) ?? tr('it was not moved'));

    if (padre.value) scheme.expanded.add(Number(padre.value));
    scheme.nodes = await fetchJson('/api/classification');
    renderClassificationTree();
    if (notice) {
      notice.textContent = tr('Moved');
      notice.className = 'form-status ok';
    }
    void renderBrowser();
  } catch (err) {
    if (notice) {
      notice.textContent = err.message;
      notice.className = 'form-status error';
    }
  }
});
