/** What every part of the interface uses. */

/** Asks the server for something. Fails with what the server says is wrong. */
export async function fetchJson(url, options) {
  const r = await fetch(url, options);
  if (r.ok) return r.json();
  const told = await r.json().catch(() => null);
  const error = new Error(told?.error ?? `${r.status} fetching ${url}`);
  throw Object.assign(error, { status: r.status, told });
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

export function formatNumber(n) {
  return new Intl.NumberFormat().format(n ?? 0);
}

/** '1 document', '3 documents'. */
export function counted(n, one, several = `${one}s`) {
  return `${formatNumber(n)} ${n === 1 ? one : several}`;
}
