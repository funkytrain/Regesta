/**
 * The language of the interface.
 *
 * English is written in the code itself, and is what is looked up in the
 * dictionary of any other language: tr('Saved') says 'Guardado' in Spanish.
 * What is missing from a dictionary shows in English.
 */

export const LANGUAGES = { en: 'English', es: 'Español' };

const KEY = 'regesta.language';

/** What the browser asks for, in order of preference. */
const wanted = globalThis.document?.documentElement ? (navigator.languages ?? [navigator.language]) : [];

function chosen() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** The one chosen, else the first the browser asks for that there is. */
export const language = [chosen(), ...wanted.map((l) => l.slice(0, 2))].find((l) => l in LANGUAGES) ?? 'en';

/** For numbers and dates: that language the way it is spoken where one is. */
export const locale = wanted.find((l) => l.startsWith(language)) ?? language;

const words = language === 'en' ? {} : (await import(`./lang/${language}.js`)).default;

/** A text in the language of the interface. {0}, {1}… are the arguments. */
export function tr(text, ...args) {
  const found = words[text] ?? words[text.replace(/\s+/g, ' ').trim()] ?? text;
  return args.length ? found.replace(/\{(\d)\}/g, (all, i) => args[i] ?? all) : found;
}

/** The same for something there is one or several of; {0} is how many. */
export function plural(n, one, several, ...args) {
  return tr(n === 1 ? one : several, formatNumber(n), ...args);
}

const numbers = new Intl.NumberFormat(locale);

export function formatNumber(n) {
  return numbers.format(n ?? 0);
}

export function setLanguage(l) {
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* with no storage, it is that of the browser */
  }
  location.reload();
}

/** Says in that language what the page came written with. */
function translatePage() {
  document.documentElement.lang = language;
  const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (all.nextNode()) {
    const { data } = all.currentNode;
    if (data.trim()) all.currentNode.data = data.replace(data.trim(), () => tr(data.trim()));
  }
  for (const name of ['title', 'placeholder', 'aria-label']) {
    for (const el of document.querySelectorAll(`[${name}]`)) el.setAttribute(name, tr(el.getAttribute(name)));
  }
}
if (language !== 'en') translatePage();
