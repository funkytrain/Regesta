/**
 * Moving about the map: zooming, dragging the sheet or a box, and the card
 * that says more about whatever is under the pointer.
 */

import { BOX, curve } from './map-layout.js';

const SMALLEST = 0.3;
const LARGEST = 2.5;
/** Any smaller, the letters cannot be read: it is not shown whole then. */
const LEAST_WHOLE = 0.58;
/** How a map that does not fit across is opened, around its centre. */
const READABLE = 0.8;
/** What is always left of the page beside the map, for a finger to scroll it. */
const STRIP = 60;
/** A press that moves less than this is a click and not a drag. */
const SLIP = 5;
const between = (x, low, high) => Math.min(high, Math.max(low, x));

/**
 * When the wheel last moved the page. The page goes on below the map: a map
 * that passes under the pointer meanwhile must not take the wheel for itself.
 */
let scrolled = -Infinity;
const PAUSE = 250;
function scrollingPage(e) {
  if (e.timeStamp - scrolled > PAUSE) return false;
  scrolled = e.timeStamp;
  return true;
}
document.addEventListener(
  'wheel',
  (e) => {
    if (!e.target.closest?.('.cmap-view')) scrolled = e.timeStamp;
  },
  { capture: true, passive: true },
);

/** How the last map was left, to find it like that on coming back to it. */
let kept = null;
let resizing = null;

/**
 * Brings a map just drawn to life. `about(node or line)` gives the inside of
 * the card, or a promise of it; `key` says which map it is.
 */
export function attachMap(view, { key, nodes, lines, sheet, about }) {
  resizing?.disconnect();
  hideCard();

  const cmap = view.querySelector('.cmap');
  const said = view.querySelector('[data-map-zoom="fit"]');
  const boxes = new Map([...view.querySelectorAll('.cmap-node')].map((el) => [el.dataset.key, el]));
  const inks = [...view.querySelectorAll('g[data-line]')];
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const original = new Map([...sheet.at].map(([k, b]) => [k, { ...b }]));

  if (kept?.key !== key) kept = { key, x: 0, y: 0, zoom: 1, width: 0, height: 0, touched: false, moved: new Map() };
  const now = kept;
  for (const [k, box] of now.moved) if (sheet.at.has(k)) sheet.at.set(k, { ...sheet.at.get(k), ...box });

  /* ---------- Where everything is ---------- */

  function put(k) {
    const box = sheet.at.get(k);
    Object.assign(boxes.get(k).style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${BOX}px` });
  }
  function draw(which = lines) {
    lines.forEach((l, i) => {
      if (!which.includes(l)) return;
      const d = curve(sheet.at.get(l.from), sheet.at.get(l.to));
      for (const path of inks[i].children) path.setAttribute('d', d);
    });
  }
  function paint() {
    cmap.style.transform = `translate(${now.x}px, ${now.y}px) scale(${now.zoom})`;
    said.textContent = `${Math.round(now.zoom * 100)} %`;
  }

  /**
   * Gives the map its height, and shows all of it, no larger than is
   * comfortable to read; or its centre, where all of it would be too small.
   * Once moved by hand it stays as it was left, around the same middle.
   */
  function fit() {
    const { clientWidth: width } = view;
    if (!width) return; // told in words: there is no drawing on view
    const page = view.closest('main').clientHeight;
    const tallest = Math.max(160, Math.min(window.innerHeight * 0.7, page - STRIP));
    const across = width / (sheet.width + 24);
    const zoom =
      across < LEAST_WHOLE ? READABLE : Math.max(LEAST_WHOLE, Math.min(1.15, across, tallest / (sheet.height + 24)));
    view.style.height = `${between(sheet.height * zoom + 24, 240, tallest)}px`;
    const { clientHeight: height } = view;
    if (now.touched) {
      now.x += (width - now.width) / 2;
      now.y += (height - now.height) / 2;
    } else {
      now.zoom = zoom;
      now.x = (width - sheet.width * zoom) / 2;
      now.y = (height - sheet.height * zoom) / 2;
    }
    Object.assign(now, { width, height });
    paint();
  }

  /** Nearer or further, leaving what is at that point of the view where it is. */
  function zoomAt(factor, x = view.clientWidth / 2, y = view.clientHeight / 2) {
    const zoom = between(now.zoom * factor, SMALLEST, LARGEST);
    now.x = x - ((x - now.x) * zoom) / now.zoom;
    now.y = y - ((y - now.y) * zoom) / now.zoom;
    now.zoom = zoom;
    now.touched = true;
    hideCard();
    paint();
  }

  for (const k of boxes.keys()) put(k);
  draw();
  fit();
  // Also when it comes on view, or the phone is turned.
  resizing = new ResizeObserver(() => {
    if (view.clientWidth !== now.width) fit();
  });
  resizing.observe(view.parentElement);

  view.addEventListener('click', (e) => {
    const how = e.target.closest('[data-map-zoom]')?.dataset.mapZoom;
    if (how === 'in') zoomAt(1.25);
    if (how === 'out') zoomAt(0.8);
    if (how !== 'fit') return;
    now.touched = false;
    now.moved.clear();
    for (const [k, box] of original) {
      sheet.at.set(k, { ...box });
      put(k);
    }
    draw();
    fit();
  });

  // A trackpad pinch arrives as Ctrl + wheel, and is always for the map.
  view.addEventListener(
    'wheel',
    (e) => {
      const pinch = e.ctrlKey || e.metaKey;
      if (!e.deltaY || (!pinch && scrollingPage(e))) return;
      e.preventDefault();
      const { left, top } = view.getBoundingClientRect();
      zoomAt(Math.exp(-between(e.deltaMode ? e.deltaY * 20 : e.deltaY, -60, 60) * 0.004), e.clientX - left, e.clientY - top);
    },
    { passive: false },
  );

  /* ---------- Dragging ---------- */

  const fingers = new Map();
  /** What is being dragged: a box by its key, or the sheet. */
  let drag = null;
  let dragged = false;
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, far: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };

  view.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.cmap-zoom')) return;
    if (e.isPrimary) {
      fingers.clear();
      dragged = false;
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag = fingers.size > 1 ? { pinch: spread() } : { box: e.target.closest('.cmap-node')?.dataset.key, from: { x: e.clientX, y: e.clientY } };
  });

  view.addEventListener('pointermove', (e) => {
    const last = fingers.get(e.pointerId);
    if (!last || !drag) return;
    const here = { x: e.clientX, y: e.clientY };

    if (!dragged) {
      if (!drag.pinch && Math.hypot(here.x - drag.from.x, here.y - drag.from.y) < SLIP) return;
      dragged = true;
      hideCard();
      light(null);
      view.classList.add('dragging');
    }
    // Only now: capturing on the press would take the click from the boxes.
    view.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, here);

    if (drag.pinch) {
      if (fingers.size < 2) return;
      const [before, after] = [drag.pinch, spread()];
      const { left, top } = view.getBoundingClientRect();
      now.x += after.x - before.x;
      now.y += after.y - before.y;
      zoomAt(after.far / before.far, after.x - left, after.y - top);
      drag.pinch = after;
      return;
    }
    const [dx, dy] = [here.x - last.x, here.y - last.y];
    if (drag.box) {
      const box = sheet.at.get(drag.box);
      box.x += dx / now.zoom;
      box.y += dy / now.zoom;
      now.moved.set(drag.box, { x: box.x, y: box.y });
      put(drag.box);
      draw(lines.filter((l) => l.from === drag.box || l.to === drag.box));
    } else {
      now.x += dx;
      now.y += dy;
      now.touched = true;
      paint();
    }
  });

  const letGo = (e) => {
    fingers.delete(e.pointerId);
    drag = null;
    if (fingers.size === 0) view.classList.remove('dragging');
  };
  view.addEventListener('pointerup', letGo);
  view.addEventListener('pointercancel', letGo);
  // Letting go of what was dragged is not pressing it.
  view.addEventListener(
    'click',
    (e) => {
      if (!dragged) return;
      dragged = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );

  /* ---------- What is under the pointer ---------- */

  /** Follows with the eye what something is connected with. */
  function light(what) {
    const on = lines.map((l) => !!what && (l === what || l.from === what.key || l.to === what.key));
    const near = new Set(what?.key ? [what.key] : []);
    lines.forEach((l, i) => {
      inks[i].classList.toggle('on', on[i]);
      if (on[i]) near.add(l.from).add(l.to);
    });
    cmap.classList.toggle('lit', !!what);
    for (const [k, el] of boxes) el.classList.toggle('on', near.has(k));
  }

  const under = (target) => {
    const el = target?.closest?.('.cmap-node, g[data-line]');
    if (!el || !view.contains(el)) return [null, null];
    return [el, el.dataset.key ? byKey.get(el.dataset.key) : lines[Number(el.dataset.line)]];
  };
  view.addEventListener('pointerover', (e) => {
    if (view.classList.contains('dragging') || e.pointerType === 'touch') return;
    const [el, what] = under(e.target);
    light(what);
    if (what) showCard(el, () => about(what), what.key ? null : { x: e.clientX, y: e.clientY });
    else hideCard();
  });
  view.addEventListener('pointerleave', () => {
    light(null);
    hideCard();
  });
  view.addEventListener('focusin', (e) => {
    const [el, what] = under(e.target);
    if (!what || !e.target.matches(':focus-visible')) return;
    // The browser scrolls what gets the focus into view: here it is the
    // sheet that moves.
    view.scrollTo(0, 0);
    const [box, frame] = [el.getBoundingClientRect(), view.getBoundingClientRect()];
    const shift = (start, end, from, to) => (start < from ? from - start + 12 : end > to ? to - end - 12 : 0);
    const [dx, dy] = [shift(box.left, box.right, frame.left, frame.right), shift(box.top, box.bottom, frame.top, frame.bottom)];
    if (dx || dy) {
      now.x += dx;
      now.y += dy;
      now.touched = true;
      paint();
    }
    light(what);
    showCard(el, () => about(what), null);
  });
  view.addEventListener('focusout', () => {
    light(null);
    hideCard();
  });
}

/* ---------- The card ---------- */

let card = null;
let shown = null;
let wait = null;

export function hideCard() {
  clearTimeout(wait);
  card?.remove();
  card = null;
  shown = null;
}

/** Below what it is about, or above it: at the sides are its connections. */
function place(el, point) {
  const at = point
    ? { left: point.x, top: point.y - 8, bottom: point.y + 8, width: 0 }
    : el.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = card;
  const gap = 8;
  const below = at.bottom + gap;
  const top = below + height + gap <= window.innerHeight ? below : Math.max(gap, at.top - height - gap);
  card.style.left = `${between(at.left + at.width / 2 - width / 2, gap, window.innerWidth - width - gap)}px`;
  card.style.top = `${top}px`;
}

function showCard(el, about, point) {
  if (el === shown) return;
  hideCard();
  shown = el;
  // A moment's wait, so that crossing the map shows and asks for nothing.
  wait = setTimeout(async () => {
    const [first, rest] = about();
    card = document.createElement('div');
    card.className = 'person-card map-card';
    card.setAttribute('role', 'tooltip');
    card.innerHTML = first;
    document.body.append(card);
    place(el, point);
    const more = await rest?.catch(() => '');
    if (!more || shown !== el || !card) return;
    card.insertAdjacentHTML('beforeend', more);
    place(el, point);
  }, 220);
}

document.addEventListener('click', hideCard, true);
document.addEventListener('scroll', hideCard, true);
document.addEventListener('keydown', (e) => e.key === 'Escape' && hideCard(), true);
