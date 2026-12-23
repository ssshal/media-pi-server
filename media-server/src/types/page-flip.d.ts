/*
 * Types for `page-flip` (StPageFlip 2.0.7).
 *
 * The package ships **no** `.d.ts` files and declares neither `types` nor
 * `exports` in its package.json, so TypeScript sees only an untyped CommonJS
 * bundle. This file declares the slice of its API this project actually uses —
 * deliberately not the whole surface, because an invented type for a method
 * nobody calls is a lie that outlives its author.
 *
 * Two consequences of that package.json are recorded here because they are
 * invisible from the call site:
 *
 * 1. **The module is imported by path, not by name.** `page-flip` has no
 *    `module` field and its `main` is a webpack UMD bundle. Importing the ESM
 *    build directly (`dist/js/page-flip.module.js`) gives a real `import()` with
 *    no CommonJS interop, which is what a lazily-loaded chunk wants.
 * 2. **`SizeType` is a `const enum` and is not exported.** It is inlined as the
 *    string literals `"fixed"` / `"stretch"` by its own build, so `size` below
 *    is typed as that union rather than as an enum that does not exist at
 *    runtime.
 */
declare module "page-flip/dist/js/page-flip.module.js" {
  export type FlipSize = "fixed" | "stretch";

  export type FlipSettings = {
    /** Page index to open on. */
    startPage: number;
    /** `"stretch"` fits the book to its parent; `"fixed"` uses `width`/`height`. */
    size: FlipSize;
    /** Page dimensions. Only the **ratio** matters when `size` is `"stretch"`,
     *  but both must still be greater than zero or the constructor throws. */
    width: number;
    height: number;
    /** Bounds applied when `size` is `"stretch"`. */
    minWidth: number;
    maxWidth: number;
    minHeight: number;
    maxHeight: number;
    /** Draw a shadow under the turning page. */
    drawShadow: boolean;
    /** Duration of a page-turn animation, in milliseconds. */
    flippingTime: number;
    /** Allow single-page portrait spreads when the container is tall. */
    usePortrait: boolean;
    startZIndex: number;
    /** Size the parent element to the book rather than the reverse. */
    autoSize: boolean;
    /** Shadow strength, 0–1. */
    maxShadowOpacity: number;
    /** Mark the first and last pages as hard covers, shown alone. */
    showCover: boolean;
    /** Swallow touch scrolls that start on the book. */
    mobileScrollSupport: boolean;
    clickEventForward: boolean;
    useMouseEvents: boolean;
    swipeDistance: number;
    showPageCorners: boolean;
    disableFlipByClick: boolean;
  };

  /**
   * Event payload. `data` is a **number** for `flip` (the new page index), a
   * **string** for `changeState` and `changeOrientation`, and an object for
   * `init` and `update`.
   */
  export type FlipEvent = {
    data: number | string | boolean | object | null;
    object: PageFlip;
  };

  export class PageFlip {
    constructor(element: HTMLElement, settings: Partial<FlipSettings>);

    on(
      eventName: "flip" | "changeState" | "changeOrientation" | "init" | "update",
      callback: (e: FlipEvent) => void
    ): this;
    off(eventName: string): void;

    /** Build the book from a list of image URLs. */
    loadFromImages(imagesHref: string[]): void;
    /** Replace the pages, keeping the reader on the page they were on. */
    updateFromImages(imagesHref: string[]): void;

    update(): void;
    destroy(): void;

    turnToNextPage(): void;
    turnToPrevPage(): void;
    turnToPage(page: number): void;

    getPageCount(): number;
    getCurrentPageIndex(): number;
    getOrientation(): "portrait" | "landscape";
  }
}
