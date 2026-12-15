/** What every part of the interface uses. */

import { tr } from './i18n.js';

/** What the server says is wrong, if it says anything. */
export function wrong(told) {
  return told?.error ? tr(told.error) + (told.detail ? `: ${told.detail}` : '') : null;
}

/** Asks the server for something. Fails with what the server says is wrong. */
export async function fetchJson(url, options) {
  const r = await fetch(url, options);
  if (r.ok) return r.json();
  const told = await r.json().catch(() => null);
  throw Object.assign(new Error(wrong(told) ?? `${r.status} fetching ${url}`), { status: r.status, told });
}

/** The same, sending something. */
export function sendJson(method, url, body = {}) {
  return fetchJson(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

/** Text as compared by a filter box: no accents, lowercase (as the main search does). */
export function fold(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Says beside a form how the saving of one of its fields went. */
export function noteSaving(notice, error) {
  if (!notice) return;
  notice.textContent = error ? error.message : tr('Saved');
  notice.className = `form-status ${error ? 'error' : 'ok'}`;
  if (error) return;
  setTimeout(() => {
    if (notice.isConnected && notice.textContent === tr('Saved')) notice.textContent = '';
  }, 1800);
}
