import { useEffect, useRef } from "react";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { bookFileUrl } from "../lib/api";

/**
 * The flip book.
 *
 * This is the effect heyzine's viewer is built on, re-implemented with the two
 * open-source pieces underneath it: **pdf.js** (the same renderer — heyzine
 * ships a custom build of it) draws each PDF page to a canvas, and
 * **StPageFlip** turns those pages with a real paper-fold animation. Nothing is
 * converted on the server and nothing is uploaded anywhere: the book is rendered
 * by the machine that is reading it, from the same Range-aware
 * `/api/books/:id/file` the plain viewer uses. That is what keeps a book on the
 * LAN.
 *
 * Three decisions are load-bearing here.
 *
 * 1. **Pages are rendered ahead of the reader, not up front.** A 300-page scan
 *    is a minute of rendering; blocking on it would mean a spinner instead of a
 *    book. Pages are rendered into `urls` as the reader approaches them — roughly
 *    {@link LOOKAHEAD} pages ahead — and the PageFlip instance is extended to
 *    include them only when it has to be. So a book opens after
 *    {@link FIRST_BATCH} pages, and the work stays proportional to how far the
 *    reader actually gets.
 *
 * 2. **Pages are `blob:` URLs, not data URLs.** `canvas.toBlob()` puts the JPEG
 *    in the browser's blob store and hands back a short URL; a base64 data URL
 *    would put the same bytes in the JavaScript heap as a string, four thirds
 *    larger. Every one of them is revoked when the reader leaves.
 *
 * 3. **Pages are drawn on an explicit white ground.** A PDF page usually has no
 *    background of its own. JPEG has no alpha channel, so `toBlob` composites a
 *    transparent page onto **black** — every book would have come out a negative.
 *    The white is the paper, and it is part of the document rather than a theme:
 *    a book page looks the same in Daylight as in Amber.
 *
 * Rendered pages are *the document*, so they are not themed — the same rule that
 * pins the film player dark in every theme. Only the desk they sit on is.
 */
export type FlipBookProps = {
  bookId: number;
  title: string;
  /** Pages rendered so far, and how many the document has. */
  onProgress: (rendered: number, total: number) => void;
  /** A failure worth showing the reader. */
  onError: (message: string) => void;
};

/** Pages rendered before the book is shown at all: the cover and a spread. */
const FIRST_BATCH = 4;
/** How far ahead of the reader pages are kept rendered. */
const LOOKAHEAD = 14;
/** The flip book is only rebuilt once this many extra pages exist. */
const GROW_BY = 4;

const MIN_PAGE_PX = 600;
const MAX_PAGE_PX = 1100;
const JPEG_QUALITY = 0.82;

/** True when the reader has asked the operating system for less motion. */
function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export default function FlipBook({ bookId, title, onProgress, onError }: FlipBookProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  /*
   * The callbacks are held in refs rather than listed as effect dependencies.
   * The effect owns a PDF document, a worker and a page-flip instance; tearing
   * all of that down because a parent re-rendered and produced a new function
   * identity would restart the book from page one every time.
   */
  const progressRef = useRef(onProgress);
  const errorRef = useRef(onError);
  progressRef.current = onProgress;
  errorRef.current = onError;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let alive = true;
    let task: PDFDocumentLoadingTask | null = null;
    let doc: PDFDocumentProxy | null = null;
    let flip: import("page-flip/dist/js/page-flip.module.js").PageFlip | null = null;

    /** Rendered page images, index 0 being page 1. Everything here is revoked on exit. */
    const urls: string[] = [];
    /** Pages the PageFlip instance currently knows about. */
    let inBook = 0;
    /** The next PDF page number to render. 1-based. */
    let nextPage = 1;
    let total = 0;
    /** Rendered page width in device pixels, fixed once from the container. */
    let pageW = MAX_PAGE_PX;
    /** The first page's aspect ratio, which is the shape of every page. */
    let ratio = 1 / Math.SQRT2;

    let pumping = false;
    let wantPump = false;

    /*
     * True while this component is itself rebuilding or loading the book.
     *
     * This guard is load-bearing, and it was found rather than reasoned about.
     * page-flip fires its `flip` event from `showSpread()`, and `showSpread()`
     * is called by `updateFromImages()` — so *extending* the book is
     * indistinguishable from a reader turning a page. Without this flag the
     * pump heard its own growth as a page turn and grew again: a feedback loop
     * that rendered the whole document. On a 150-page book it was still
     * climbing (61 → 79 pages) nine seconds after the reader stopped touching
     * it, which is exactly the cost that rendering ahead of the reader exists
     * to avoid. A 25-page book hid it completely, because rendering everything
     * and finishing the book look the same.
     */
    let mutating = false;

    const fail = (err: unknown) => {
      // A destroyed document throws on its next use. That is this effect's own
      // cleanup, not a broken book, so it must never reach the reader.
      if (!alive) return;
      const message = err instanceof Error ? err.message : String(err);
      errorRef.current(message);
    };

    /** Draw one PDF page and return a blob URL for it. */
    const renderPage = async (n: number): Promise<string> => {
      if (!doc) throw new Error("The document closed before it finished rendering.");
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: pageW / base.width });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      // `background` is what stops a page with no background of its own from
      // being composited onto black. See the note at the top of this file.
      await page.render({ canvas, viewport, background: "#ffffff" }).promise;

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY)
      );

      // Free the backing store immediately rather than waiting for the GC: a
      // 300-page book would otherwise hold every canvas it ever drew.
      page.cleanup();
      canvas.width = 1;
      canvas.height = 1;

      if (!blob) throw new Error("The browser could not encode a rendered page.");
      return URL.createObjectURL(blob);
    };

    /** Extend the book to include pages that have been rendered since it was built. */
    const grow = (force: boolean) => {
      if (!flip || urls.length === inBook) return;
      if (!force && urls.length - inBook < GROW_BY) return;
      mutating = true;
      try {
        flip.updateFromImages(urls.slice());
      } finally {
        mutating = false;
      }
      inBook = urls.length;
    };

    /** Render forward until the reader has {@link LOOKAHEAD} pages in hand. */
    const renderAhead = async () => {
      while (alive && nextPage <= total) {
        const current = flip ? flip.getCurrentPageIndex() : 0;
        if (nextPage > current + LOOKAHEAD) break;
        urls.push(await renderPage(nextPage));
        nextPage += 1;
        progressRef.current(urls.length, total);
      }
      if (!alive) return;
      const current = flip ? flip.getCurrentPageIndex() : 0;
      // Grow when there is a worthwhile batch to add, or when the reader is
      // about to run out of pages and the book has to catch up now.
      grow(current + 2 >= inBook);
    };

    /*
     * One renderer at a time.
     *
     * Page turns arrive faster than pages render, and two concurrent pumps would
     * interleave `urls` out of document order. A flip while a pump is running
     * just raises the flag; the running loop picks it up, and because the
     * horizon is re-read on every iteration it already extends to wherever the
     * reader has got to.
     */
    const schedulePump = () => {
      wantPump = true;
      if (pumping) return;
      pumping = true;
      void (async () => {
        try {
          while (alive && wantPump) {
            wantPump = false;
            await renderAhead();
          }
        } catch (err) {
          fail(err);
        } finally {
          pumping = false;
        }
      })();
    };

    /** Build the PageFlip instance around whatever has been rendered so far. */
    const createFlip = async () => {
      const { PageFlip } = await import("page-flip/dist/js/page-flip.module.js");
      if (!alive) return;

      flip = new PageFlip(host, {
        startPage: 0,
        size: "stretch",
        // Only the ratio matters under "stretch", but both must be non-zero or
        // the constructor throws — which is exactly what a hidden container
        // would have produced.
        width: Math.round(1000 * ratio),
        height: 1000,
        minWidth: 200,
        maxWidth: 2400,
        minHeight: 200,
        maxHeight: 2400,
        drawShadow: true,
        // The fold is the feature, so it is not disabled under reduced motion —
        // it is made brief, which is the honest reading of the request.
        flippingTime: prefersReducedMotion() ? 120 : 800,
        usePortrait: true,
        autoSize: false,
        maxShadowOpacity: 0.45,
        // The cover and the back page are hard, and shown alone, as in a book.
        showCover: true,
        mobileScrollSupport: true,
        clickEventForward: false,
        useMouseEvents: true,
        swipeDistance: 20,
        showPageCorners: true,
        disableFlipByClick: false
      });

      // Only a real page turn extends the book. See `mutating` above.
      flip.on("flip", () => {
        if (!mutating) schedulePump();
      });

      inBook = urls.length;
      mutating = true;
      try {
        flip.loadFromImages(urls.slice());
      } finally {
        mutating = false;
      }
    };

    (async () => {
      try {
        // pdf.js is imported here rather than at the top of the module so that
        // it lands in this component's own chunk. A reader who never opens a
        // book never downloads a byte of it.
        const pdfjs = await import("pdfjs-dist");
        if (!alive) return;
        pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

        /*
         * `url` rather than an ArrayBuffer: pdf.js reads the file with byte
         * ranges and fetches pages as it needs them, so a 200 MB scan starts on
         * page 1 instead of after a 200 MB download. The route already answers
         * honest 200/206 responses (see `lib/serve-file.ts`) — this is what that
         * decision was for.
         */
        const loaded = pdfjs.getDocument({ url: bookFileUrl(bookId) });
        task = loaded;
        doc = await loaded.promise;
        if (!alive) {
          // In pdf.js 6 teardown belongs to the *loading task*, not the document:
          // `PDFDocumentProxy` has no `destroy()`. Destroying the task is what
          // aborts the in-flight range requests and stops the worker, which is
          // the part that actually matters when a reader navigates away
          // mid-render.
          void loaded.destroy();
          doc = null;
          return;
        }

        total = doc.numPages;
        if (total === 0) throw new Error("This PDF has no pages.");

        // Fix the page shape and resolution from the first page and the space
        // the book has to fill.
        const first = await doc.getPage(1);
        const base = first.getViewport({ scale: 1 });
        ratio = base.width / base.height;
        const preferred = (host.clientWidth / 2) * (window.devicePixelRatio || 1);
        pageW = Math.round(Math.min(MAX_PAGE_PX, Math.max(MIN_PAGE_PX, preferred)));
        first.cleanup();

        progressRef.current(0, total);

        // Just enough pages to open the book on.
        while (alive && nextPage <= Math.min(total, FIRST_BATCH)) {
          urls.push(await renderPage(nextPage));
          nextPage += 1;
          progressRef.current(urls.length, total);
        }
        if (!alive) return;

        await createFlip();
        if (!alive) return;

        // Everything else follows the reader.
        schedulePump();
      } catch (err) {
        fail(err);
      }
    })();

    /*
     * `update()` is what re-fits the book to its container. Under "stretch" the
     * pages are laid out from the parent's size, so a rotation or a window
     * resize leaves the old geometry behind until this is called.
     */
    const observer = new ResizeObserver(() => {
      if (!alive || !flip) return;
      try {
        flip.update();
      } catch {
        // A resize that lands mid-teardown is not worth reporting.
      }
    });
    observer.observe(host);

    return () => {
      alive = false;
      observer.disconnect();

      try {
        flip?.destroy();
      } catch {
        // `destroy` on a half-built instance has nothing to unwind.
      }
      flip = null;

      // page-flip appends its own element tree to the host, and React will not
      // remove nodes it did not create.
      host.replaceChildren();

      if (task) {
        void task.destroy();
        task = null;
      }
      doc = null;

      for (const url of urls) URL.revokeObjectURL(url);
      urls.length = 0;
    };
  }, [bookId]);

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label={`${title} — flip book`}
      className="flip-book h-full w-full"
    />
  );
}
