/**
 * Where each thing goes in the map: the centre in the middle, what is next to
 * it in a column at each side, and what is beyond in the outer ones. In
 * columns, every name has a line to itself and none covers another.
 *
 * In pixels of a sheet of its own, which is then moved and zoomed as a whole.
 */

// Five columns fit on a laptop with the letters still easy to read.
const WIDE = 190;
const GAP = 56;
/** Height of a box, and from the top of one to the next. */
export const BOX = 60;
const ROW = 72;
const step = WIDE + GAP;
const COLUMNS = { outerLeft: 0, innerLeft: step, center: 2 * step, innerRight: 3 * step, outerRight: 4 * step };

/**
 * Spreads the nodes over the columns. What is connected goes to the same side
 * and at a similar height, as far as both sides stay even.
 *
 * Returns the size of the sheet, and the box of each node by its key.
 */
export function layout(nodes, lines) {
  const joined = new Map(nodes.map((n) => [n.key, new Set()]));
  for (const { from, to } of lines) {
    joined.get(from)?.add(to);
    joined.get(to)?.add(from);
  }
  const inner = nodes.filter((n) => n.ring === 1);
  const outer = nodes.filter((n) => n.ring === 2);

  const sides = { left: [], right: [] };
  const beyond = { left: new Set(), right: new Set() };
  const half = Math.ceil(inner.length / 2);
  for (const n of inner) {
    const theirs = [...joined.get(n.key)].filter((k) => outer.some((o) => o.key === k));
    const shared = (side) => theirs.filter((k) => beyond[side].has(k)).length;
    let side = shared('left') >= shared('right') ? 'left' : 'right';
    if (sides[side].length >= half) side = side === 'left' ? 'right' : 'left';
    sides[side].push(n);
    for (const k of theirs) beyond[side].add(k);
  }

  const outerSides = { left: [], right: [] };
  const outerHalf = Math.ceil(outer.length / 2) + 1;
  for (const n of outer) {
    const near = (side) => sides[side].filter((i) => joined.get(n.key).has(i.key)).length;
    let side = near('left') >= near('right') ? 'left' : 'right';
    if (outerSides[side].length >= outerHalf) side = side === 'left' ? 'right' : 'left';
    outerSides[side].push(n);
  }

  const rows = Math.max(1, sides.left.length, sides.right.length, outerSides.left.length, outerSides.right.length);
  const height = rows * ROW;
  const at = new Map();
  const column = (list, name) => {
    const start = (height - list.length * ROW) / 2 + (ROW - BOX) / 2;
    list.forEach((n, i) => at.set(n.key, { x: COLUMNS[name], y: start + i * ROW, w: WIDE }));
  };
  column(nodes.filter((n) => n.ring === 0), 'center');
  column(sides.left, 'innerLeft');
  column(sides.right, 'innerRight');
  for (const side of ['left', 'right']) {
    // Beside those they are connected with, on average.
    const level = (n) => {
      const tops = [...joined.get(n.key)].flatMap((k) => (at.has(k) ? [at.get(k).y] : []));
      return tops.reduce((a, b) => a + b, 0) / (tops.length || 1);
    };
    const levels = new Map(outerSides[side].map((n) => [n.key, level(n)]));
    outerSides[side].sort((a, b) => levels.get(a.key) - levels.get(b.key));
  }
  column(outerSides.left, 'outerLeft');
  column(outerSides.right, 'outerRight');
  return { width: 4 * step + WIDE, height, at };
}

/** The curve between two boxes, from the sides that face each other. */
export function curve(a, b) {
  const [first, last] = a.x <= b.x ? [a, b] : [b, a];
  if (last.x >= first.x + first.w) {
    const [x1, y1, x2, y2] = [first.x + first.w, first.y + BOX / 2, last.x, last.y + BOX / 2];
    const mid = (x1 + x2) / 2;
    return `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
  }
  // One above the other, once they have been moved by hand.
  const [over, under] = a.y <= b.y ? [a, b] : [b, a];
  const [x1, y1, x2, y2] = [over.x + over.w / 2, over.y + BOX, under.x + under.w / 2, under.y];
  const mid = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
}
