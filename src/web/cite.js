/**
 * «Cite»: the reference of the document open in the viewer, ready to paste.
 *
 * The text is made by citation.js from the record as the server has it right
 * now, every time the panel is opened, so a correction just typed is in it.
 */

import { fetchJson, esc } from './common.js';
import { tr, language } from './i18n.js';
import { buildCitation } from './citation.js';
import { state } from './state.js';

const STYLE = 'regesta.citationStyle';
const DATE_RULE = 'regesta.citationDate';
export const CITATION_STYLES = ['gramps', 'text'];
export const CITATION_DATE_RULES = ['provenance', 'today'];

function read(key, allowed, fallback) {
  try {
    const v = localStorage.getItem(key);
    return allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* it only lasts this session */
  }
}

/** The format the panel opens in. Kept in this browser, like the language of the screen. */
export const chosenStyle = () => read(STYLE, CITATION_STYLES, 'gramps');
export const setCitationStyle = (v) => write(STYLE, v);

/**
 * Which date a citation says it was consulted on: the one in the provenance
 * (the day at the archive), or today's.
 */
export const citationDateRule = () => read(DATE_RULE, CITATION_DATE_RULES, 'provenance');
export const setCitationDateRule = (v) => write(DATE_RULE, v);

/** What could not be filled in, said so the user knows the citation is partial. */
function missingNames() {
  return {
    archive: tr('the archive'),
    reference: tr('the reference code'),
    folio: tr('the folio'),
    date: tr('the date'),
  };
}

/**
 * Copies a text. On a page served over plain http (a NAS, by its address)
 * the clipboard of the browser is not offered, so there is the old way.
 */
export async function copyText(text) {
  try {
    if (navigator.clipboard && globalThis.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* falls through to the old way */
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(area);
  area.select();
  let done = false;
  try {
    done = document.execCommand('copy');
  } catch {
    done = false;
  }
  area.remove();
  return done;
}

function panelHtml(c, style) {
  const names = missingNames();
  const shown = style === 'gramps' ? c.gramps : c.text;
  return `
    <div class="cite-bar">
      <label>${tr('Format')}
        <select id="cite-style">
          <option value="gramps"${style === 'gramps' ? ' selected' : ''}>Gramps</option>
          <option value="text"${style === 'text' ? ' selected' : ''}>${tr('Free text')}</option>
        </select>
      </label>
    </div>
    <textarea id="cite-text" class="cite-text" readonly rows="${style === 'gramps' ? 5 : 4}">${esc(shown)}</textarea>
    <div class="cite-actions">
      <button type="button" data-copy="all">${tr('Copy')}</button>
      ${
        style === 'gramps'
          ? `<button type="button" data-copy="source"${c.source ? '' : ' disabled'}>${tr('Copy source')}</button>
             <button type="button" data-copy="page"${c.page ? '' : ' disabled'}>${tr('Copy volume/page')}</button>`
          : ''
      }
      <span class="form-status" id="cite-status" role="status"></span>
    </div>
    ${
      c.missing.length
        ? `<p class="gramps-pista">${tr('Not in the record yet: {0}.', c.missing.map((m) => names[m]).join(', '))}</p>`
        : ''
    }`;
}

async function openPanel(panel, button) {
  const id = state.documentoAbierto;
  const d = await fetchJson(`/api/document/${id}`);
  // Another document may have been opened while this one was being fetched.
  if (id !== state.documentoAbierto || !panel.isConnected) return;
  panel.dataset.document = String(id);
  panel._citation = buildCitation(d, language, new Date(), { consulted: citationDateRule() });
  panel.innerHTML = panelHtml(panel._citation, chosenStyle());
  panel.hidden = false;
  button.setAttribute('aria-expanded', 'true');
}

document.addEventListener('click', async (e) => {
  const button = e.target.closest('#record-cite');
  const panel = document.getElementById('record-cite-panel');

  if (button && panel) {
    if (!panel.hidden) {
      panel.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      return;
    }
    try {
      await openPanel(panel, button);
    } catch {
      panel.innerHTML = `<p class="form-status error">${tr('Could not save')}</p>`;
      panel.hidden = false;
    }
    return;
  }

  const copy = e.target.closest('#record-cite-panel [data-copy]');
  if (!copy || !panel?._citation) return;
  const c = panel._citation;
  const style = chosenStyle();
  const text =
    copy.dataset.copy === 'source' ? c.source
    : copy.dataset.copy === 'page' ? c.page
    : style === 'gramps' ? c.gramps : c.text;
  const done = await copyText(text);
  const status = document.getElementById('cite-status');
  if (status) {
    status.textContent = done ? tr('Copied') : tr('Select the text and copy it');
    status.className = `form-status ${done ? 'ok' : 'error'}`;
  }
});

document.addEventListener('change', (e) => {
  if (e.target.id !== 'cite-style') return;
  const panel = document.getElementById('record-cite-panel');
  setCitationStyle(e.target.value);
  if (panel?._citation) panel.innerHTML = panelHtml(panel._citation, chosenStyle());
});
