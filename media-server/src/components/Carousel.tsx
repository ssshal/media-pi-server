import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { carouselImageUrl } from "../lib/api";
import type { CarouselSlide } from "../lib/types";
import { isLite } from "../lib/device";

/** How long a slide is held before the next one is brought in. */
const INTERVAL_MS = 6500;

function reducedMotion(): boolean {
  return typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The home page hero: a slideshow of images uploaded from the admin panel.
 *
 * There is no featured film behind this any more. Slides are decoration, so the
 * component degrades quietly rather than loudly: with no slides it renders
 * nothing at all and the caller decides what to put in its place.
 *
 * Autoplay stops when the pointer is over the carousel, when the tab is hidden,
 * and when the viewer has asked for reduced motion — an image that changes on
 * its own is exactly what that setting is about.
 */
export default function Carousel({ slides }: { slides: CarouselSlide[] }) {
  const count = slides.length;
  const [index, setIndex] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [reduced] = useState(reducedMotion);
  const lite = isLite();
  const touchX = useRef<number | null>(null);

  const go = useCallback(
    (next: number) => {
      if (count === 0) return;
      setIndex(((next % count) + count) % count);
    },
    [count]
  );

  // Slides can shrink under us if the admin deletes one in another tab.
  useEffect(() => {
    if (count > 0 && index >= count) setIndex(0);
  }, [count, index]);

  const playing = count > 1 && !hovering && !hidden && !reduced;

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => setIndex((i) => (i + 1) % count), INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [playing, count]);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Warm the neighbouring images so a transition is never a blank frame.
  useEffect(() => {
    if (count < 2) return;
    for (const step of [1, -1]) {
      const image = new Image();
      image.src = carouselImageUrl(slides[(index + step + count) % count]);
    }
  }, [index, count, slides]);

  if (count === 0) return null;

  const slide = slides[index];
  const startX = (x: number) => { touchX.current = x; };
  const endX = (x: number) => {
    const from = touchX.current;
    touchX.current = null;
    if (from === null) return;
    const dx = x - from;
    if (Math.abs(dx) < 48) return;
    go(index + (dx < 0 ? 1 : -1));
  };

  return (
    <section
      className="relative -mt-[72px] h-[clamp(300px,58vh,640px)] overflow-hidden outline-none"
      role="region"
      aria-roledescription="carousel"
      aria-label="Featured images"
      tabIndex={0}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onFocus={() => setHovering(true)}
      onBlur={() => setHovering(false)}
      onTouchStart={(e) => startX(e.touches[0].clientX)}
      onTouchEnd={(e) => endX(e.changedTouches[0].clientX)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") { e.preventDefault(); go(index - 1); }
        if (e.key === "ArrowRight") { e.preventDefault(); go(index + 1); }
      }}
    >
      <div className="absolute inset-0">
        <AnimatePresence initial={false}>
          <motion.div
            key={slide.id}
            className="absolute inset-0"
            initial={{ opacity: 0, scale: reduced || lite ? 1 : 1.06 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced || lite ? 0.35 : 1.1, ease: [0.22, 1, 0.36, 1] }}
          >
            <img
              src={carouselImageUrl(slide)}
              alt=""
              className="h-full w-full object-cover"
              draggable={false}
            />
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Scrims: one keeps the sticky header legible, one dissolves the image
          into the page so the carousel has no hard bottom edge. */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-void/75 via-void/10 to-void" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-void/80 via-void/20 to-transparent" />

      {/* Caption */}
      <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-4 px-4 pb-8 sm:px-6 lg:px-10">
        <AnimatePresence mode="wait">
          {slide.caption && (
            <motion.p
              key={slide.id}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.45, ease: "easeOut" }}
              className="max-w-2xl font-display text-[clamp(1.15rem,2.4vw,2rem)] leading-snug text-glow"
            >
              {slide.caption}
            </motion.p>
          )}
        </AnimatePresence>

        {count > 1 && (
          <div className="flex items-center gap-3">
            <div className="glass flex items-center gap-1 rounded-full p-1">
              <button
                type="button"
                onClick={() => go(index - 1)}
                aria-label="Previous image"
                className="grid h-8 w-8 place-items-center rounded-full text-ink-dim transition hover:bg-fill-strong hover:text-accent"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => go(index + 1)}
                aria-label="Next image"
                className="grid h-8 w-8 place-items-center rounded-full text-ink-dim transition hover:bg-fill-strong hover:text-accent"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {slides.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => go(i)}
                  aria-label={`Go to image ${i + 1} of ${count}`}
                  aria-current={i === index}
                  className="group grid h-6 place-items-center px-0.5"
                >
                  <span
                    className={`block h-1.5 rounded-full transition-all duration-300 ${
                      i === index
                        ? "w-6 bg-gradient-to-r from-accent to-accent-2"
                        : "w-1.5 bg-ink/30 group-hover:bg-ink/60"
                    }`}
                  />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Time until the next slide. Paused rather than unmounted on hover, so
          the bar does not disappear under the pointer. Omitted in Lite mode. */}
      {count > 1 && !reduced && !lite && (
        <div className="absolute inset-x-0 bottom-0 z-10 h-[3px] bg-ink/10">
          <div
            key={index}
            className="carousel-progress h-full origin-left bg-gradient-to-r from-accent to-accent-2"
            style={{
              animationDuration: `${INTERVAL_MS}ms`,
              animationPlayState: playing ? "running" : "paused"
            }}
          />
        </div>
      )}
    </section>
  );
}
