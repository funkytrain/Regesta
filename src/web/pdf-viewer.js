/**
 * Showing a PDF.
 *
 * Each page has its place on screen from the start, but is only drawn while
 * it is near: a drawn page takes some ten megabytes of memory, and a register
 * has three hundred of them. Pages left behind are thrown away.
 */

import { markOnPage } from './find-in-document.js';

/**
 * Only the pieces a page needs are asked for: left to itself PDF.js goes on to
 * download the whole file, which for a scanned book is hundreds of megabytes.
 */
export const pdfSource = (id) => ({
  url: `/file/${id}`,
  disableAutoFetch: true,
  disableStream: true,
  rangeChunkSize: 512 * 1024,
  // The security policy of the application does not allow it.
  isEvalSupported: false,
});

/** PDF.js is loaded only the first time it is needed. */
let loaded = null;
export function loadPdfJs() {
  loaded ??= import('/vendor/pdfjs/pdf.min.mjs').then((m) => {
    m.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    return m;
  });
  return loaded;
}

/** Fitted to the width, pages do not grow beyond this. */
const FITTED_WIDTH = 900;
/** Drawing a page enlarged, the detail stops growing here: 16 megapixels. */
const MAX_PIXELS = 16_000_000;
/** Matches marked at most. Past this, nobody is going through them. */
const MAX_MARKS = 2000;

export class PdfViewer {
  /**
   * @param {HTMLElement} scroller what scrolls
   * @param {HTMLElement} sheets   where the pages go, inside it
   */
  constructor(scroller, sheets) {
    this.scroller = scroller;
    this.sheets = sheets;
    this.pages = [];
    /** Null: fitted to the width. Otherwise, the zoom chosen by the user. */
    this.scale = null;
    /** Identifies what is open, to drop what is still on its way for the rest. */
    this.opening = 0;
    this.drawing = false;
    this.observer = null;
    this.task = null;
    this.pdf = null;
  }

  get pageCount() {
    return this.pdf?.numPages ?? 0;
  }

  /** Opens a document. Resolves to false if another was opened meanwhile. */
  async open(id) {
    this.close();
    const mine = this.opening;

    const pdfjs = await loadPdfJs();
    if (mine !== this.opening) return false;
    const task = pdfjs.getDocument(pdfSource(id));
    this.task = task;
    const pdf = await task.promise;
    const first = await pdf.getPage(1);
    if (mine !== this.opening) return false;

    this.pdf = pdf;
    // Until a page is reached, it is taken to be as large as the first one.
    const { width, height } = first.getViewport({ scale: 1 });
    this.pages = Array.from({ length: pdf.numPages }, (_, i) => this.makeSheet(i + 1, width, height));
    this.sheets.replaceChildren(...this.pages.map((p) => p.sheet));
    this.layOut();
    this.scroller.scrollTop = 0;

    this.observer = new IntersectionObserver((entries) => this.onScroll(entries), {
      root: this.scroller,
      // A screen ahead and another behind.
      rootMargin: '100% 0px',
    });
    for (const p of this.pages) this.observer.observe(p.sheet);
    return true;
  }

  /** Lets go of the document, and of the memory it takes. */
  close() {
    this.opening++;
    this.observer?.disconnect();
    this.observer = null;
    for (const p of this.pages) this.discard(p);
    this.pages = [];
    this.sheets.replaceChildren();
    void this.task?.destroy().catch(() => {});
    this.task = null;
    this.pdf = null;
    this.scale = null;
  }

  makeSheet(number, width, height) {
    const sheet = document.createElement('div');
    sheet.className = 'pdf-sheet';
    const p = { number, width, height, sheet, canvas: null, render: null, near: false, stale: false, failed: false };
    sheet.pdfPage = p;
    if (this.pageCount > 1) {
      const tag = document.createElement('span');
      tag.className = 'pdf-number';
      tag.textContent = `${number} / ${this.pageCount}`;
      sheet.append(tag);
    }
    return p;
  }

  /** Gives the pages their size on screen, drawn or not. */
  layOut(pages = this.pages) {
    this.sheets.classList.toggle('zoomed', this.scale !== null);
    for (const p of pages) {
      p.sheet.style.width =
        this.scale === null ? `min(${FITTED_WIDTH}px, 100%)` : `${p.width * this.scale}px`;
      p.sheet.style.aspectRatio = `${p.width} / ${p.height}`;
    }
  }

  /** The real size of a page, once it is known. */
  resize(p, { width, height }) {
    if (p.width === width && p.height === height) return;
    p.width = width;
    p.height = height;
    this.layOut([p]);
  }

  onScroll(entries) {
    for (const e of entries) {
      const p = e.target.pdfPage;
      p.near = e.isIntersecting;
      if (!p.near) this.discard(p);
    }
    void this.drawNear();
  }

  discard(p) {
    p.render?.cancel();
    p.render = null;
    if (!p.canvas) return;
    // Emptied, because some browsers are slow to free a canvas let go of.
    p.canvas.width = p.canvas.height = 0;
    p.canvas.remove();
    p.canvas = null;
  }

  /** Draws the pages that are near, the closest first, one at a time. */
  async drawNear() {
    if (this.drawing) return;
    this.drawing = true;
    try {
      for (let p = this.nextToDraw(); p; p = this.nextToDraw()) {
        try {
          await this.draw(p);
        } catch (e) {
          // Cancelled, because it was left behind: it may yet come back.
          if (e?.name !== 'RenderingCancelledException') p.failed = true;
        }
      }
    } finally {
      this.drawing = false;
    }
  }

  nextToDraw() {
    const view = this.scroller.getBoundingClientRect();
    const middle = view.top + view.height / 2;
    let best = null;
    let closest = Infinity;
    for (const p of this.pages) {
      if (!p.near || p.failed || (p.canvas && !p.stale)) continue;
      const box = p.sheet.getBoundingClientRect();
      const distance = Math.max(box.top - middle, middle - box.bottom, 0);
      if (distance < closest) [best, closest] = [p, distance];
    }
    return best;
  }

  async draw(p) {
    const page = await this.pdf.getPage(p.number);
    if (!this.pages.includes(p)) return; // another document was opened
    const size = page.getViewport({ scale: 1 });
    this.resize(p, size);

    const width = p.sheet.clientWidth;
    if (!p.near || width === 0) {
      p.near = false;
      return;
    }
    // Multiplied by the density of the screen, so that the text is not blurry.
    const density = Math.min(2, window.devicePixelRatio || 1);
    const wanted = (width / size.width) * density;
    const scale = Math.min(wanted, Math.sqrt(MAX_PIXELS / (size.width * size.height)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    p.stale = false;
    p.render = page.render({ canvasContext: canvas.getContext('2d'), viewport });
    await p.render.promise;
    p.render = null;
    page.cleanup();

    if (!this.pages.includes(p) || !p.near) return;
    this.discard(p);
    p.canvas = canvas;
    p.sheet.prepend(canvas);
  }

  /** Changes the zoom: 'in', 'out' or 'fit'. What was on screen stays there. */
  zoom(action) {
    if (this.pages.length === 0) return;

    const top = this.scroller.scrollTop;
    const offset = (p) => p.sheet.offsetTop - this.sheets.offsetTop;
    const anchor = this.pages.findLast((p) => offset(p) <= top) ?? this.pages[0];
    const within = (top - offset(anchor)) / anchor.sheet.offsetHeight;

    if (action === 'fit') {
      this.scale = null;
    } else {
      // From the size it has on screen, or the first step would be a jump.
      const now = this.scale ?? anchor.sheet.clientWidth / anchor.width;
      this.scale = Math.max(0.2, Math.min(5, action === 'in' ? now * 1.25 : now / 1.25));
    }
    this.layOut();
    this.scroller.scrollTop = offset(anchor) + within * anchor.sheet.offsetHeight;

    for (const p of this.pages) p.stale = true;
    void this.drawNear();
  }

  /**
   * Marks every match, page by page, without drawing any: a mark already
   * brings its page into view when it is scrolled to.
   *
   * @param {(marks: HTMLElement[]) => void} found the ones of each page
   * @param {() => boolean} cancelled
   */
  async find(term, found, cancelled) {
    const { pdf, pages } = this;
    let total = 0;
    for (const p of pages) {
      const page = await pdf.getPage(p.number);
      const content = await page.getTextContent();
      if (cancelled() || pages !== this.pages) return;

      const viewport = page.getViewport({ scale: 1 });
      const marks = markOnPage(content, viewport, p.sheet, term);
      if (marks.length === 0) continue;
      this.resize(p, viewport);
      found(marks);
      total += marks.length;
      if (total >= MAX_MARKS) return;
    }
  }
}
