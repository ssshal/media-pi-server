import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Sparkles } from "lucide-react";
import Carousel from "../components/Carousel";
import AdsBannerWidget from "../components/AdsBanner";
import MovieGrid from "../components/MovieGrid";
import ListSection from "../components/ListSection";
import TrackList from "../components/TrackList";
import BookList from "../components/BookList";
import { HeroSkeleton } from "../components/Skeletons";
import ErrorState from "../components/ErrorState";
import { api } from "../lib/api";
import type { AdsBanner, Book, CarouselSlide, Track } from "../lib/types";
import { useSite } from "../lib/site";

/** How much of each library the home page shows before the "see more" link. */
const PREVIEW = 20;

/**
 * The home page, in five bands.
 *
 *   1. A carousel of images the admin uploaded — this replaced the old
 *      full-bleed hero, which showed a featured film's backdrop and title.
 *   2. An optional ad image, if the admin has uploaded one.
 *   3. The twenty newest films, as a grid.
 *   4. The twenty newest songs, as a tracklist.
 *   5. The twenty newest books, as a list.
 *
 * The two shelves that used to sit here — "Recently added" and "Continue
 * watching" — were removed on request: the newest films are already the first
 * thing the grid shows, and a per-browser resume list belongs on the film page
 * rather than on the front door.
 *
 * Each band is a window, not the whole library. Films, music and books all end
 * in the same "see more" link through to the page that searches and filters
 * them, which keeps one home page request per library instead of paging whole
 * collections into the reader's scroll.
 */
export default function Home() {
  const { config } = useSite();
  const [slides, setSlides] = useState<CarouselSlide[] | null>(null);
  const [banner, setBanner] = useState<AdsBanner | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [trackTotal, setTrackTotal] = useState(0);
  const [books, setBooks] = useState<Book[]>([]);
  const [bookTotal, setBookTotal] = useState(0);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;

    Promise.all([
      api.stats(),
      // Every one of these is decoration beside the film grid, so a failure in
      // any of them degrades to an empty section rather than taking the page
      // down. The film grid loads itself and reports its own errors.
      api.carousel().catch(() => ({ slides: [] as CarouselSlide[] })),
      api.ads().catch(() => ({ banner: null as AdsBanner | null })),
      api.tracks({ sort: "recent", limit: PREVIEW }).catch(() => ({ tracks: [] as Track[], total: 0 })),
      api.books({ sort: "recent", limit: PREVIEW }).catch(() => ({ books: [] as Book[], total: 0 }))
    ])
      .then(([stats, carouselData, adsData, trackData, bookData]) => {
        if (!alive) return;
        setTotal(stats.movies);
        setSlides(carouselData.slides);
        setBanner(adsData.banner);
        setTracks(trackData.tracks);
        setTrackTotal(trackData.total);
        setBooks(bookData.books);
        setBookTotal(bookData.total);
      })
      .catch((err) => alive && setError(err.message));

    return () => { alive = false; };
  }, []);

  if (error) return <ErrorState message={error} hint="Is the server running on port 8080?" />;

  return (
    <div>
      {/* --------------------------------------------------------- carousel */}
      {slides === null ? (
        <HeroSkeleton />
      ) : slides.length > 0 ? (
        <Carousel slides={slides} />
      ) : (
        <BrandStrip siteName={config.siteName} total={total} />
      )}

      {/* Ads banner — rendered only when an admin has actually uploaded one. */}
      {banner && <AdsBannerWidget banner={banner} />}

      {/* ----------------------------------------------------------- films */}
      <div className="relative z-10 mt-14">
        <MovieGrid
          title="Latest films"
          sort="recent"
          pageSize={PREVIEW}
          seeMoreTo="/browse"
          seeMoreLabel="See more films"
          emptyState={<EmptyLibrary />}
        />
      </div>

      {/* ----------------------------------------------------------- music */}
      <div className="relative z-10 mt-16">
        <ListSection
          title="Latest music"
          count={
            trackTotal > 0
              ? `${trackTotal} ${trackTotal === 1 ? "song" : "songs"} · newest first`
              : undefined
          }
          seeMoreTo="/music"
          seeMoreLabel="See more music"
        >
          {tracks.length > 0 ? (
            <TrackList tracks={tracks} />
          ) : (
            <EmptyNote>
              No music yet. Songs added in the admin panel appear here as a tracklist — names and
              singers, nothing else.
            </EmptyNote>
          )}
        </ListSection>
      </div>

      {/* ----------------------------------------------------------- books */}
      <div className="relative z-10 mt-16">
        <ListSection
          title="Latest books"
          count={
            bookTotal > 0
              ? `${bookTotal} ${bookTotal === 1 ? "book" : "books"} · newest first`
              : undefined
          }
          seeMoreTo="/books"
          seeMoreLabel="See more books"
        >
          {books.length > 0 ? (
            <BookList books={books} />
          ) : (
            <EmptyNote>
              No books yet. PDFs uploaded in the admin panel appear here, and open in the reader.
            </EmptyNote>
          )}
        </ListSection>
      </div>
    </div>
  );
}

/** A quiet placeholder for a section that has nothing in it yet. */
function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="glass rounded-[18px] px-5 py-6 text-[13px] text-ink-dim">{children}</div>
  );
}

/**
 * Shown when no slides have been uploaded yet.
 *
 * Deliberately not the old hero: it carries no film, only the site's own name,
 * so it cannot be mistaken for a featured title. Uploading a single slide
 * replaces it entirely.
 */
function BrandStrip({ siteName, total }: { siteName: string; total: number }) {
  return (
    <section className="relative -mt-[72px] flex h-[clamp(240px,42vh,420px)] items-end overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-void-3 via-void-2 to-void" />
      <div className="pointer-events-none absolute -left-24 -top-16 h-[380px] w-[380px] rounded-full bg-accent/20 blur-[130px]" />
      <div className="absolute inset-0 bg-gradient-to-b from-void/70 via-transparent to-void" />

      <div className="relative z-10 w-full px-4 pb-10 pt-32 sm:px-6 lg:px-10">
        <span className="glass inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-accent">
          <Sparkles className="h-3 w-3" />
          Your private cinema
        </span>
        <h1 className="mt-4 font-display text-[clamp(1.9rem,5vw,3.2rem)] font-semibold tracking-tight text-glow">
          {siteName}
        </h1>
        <p className="mt-2 font-mono text-[11px] text-ink-faint">
          {total > 0
            ? `${total} ${total === 1 ? "film" : "films"} ready to stream`
            : "Add films from the admin panel and they will appear here."}
        </p>
      </div>
    </section>
  );
}

function EmptyLibrary() {
  return (
    <div className="glass rounded-[28px] px-8 py-14 text-center">
      <h3 className="font-display text-2xl">The screen is dark</h3>
      <p className="mx-auto mt-2 max-w-md text-sm text-ink-dim">
        No films yet. Sign in to the admin panel to upload your first one.
      </p>
      <Link to="/admin" className="glass accent-glow mt-6 inline-flex rounded-full px-5 py-2.5 text-sm text-accent">
        Open admin panel
      </Link>
    </div>
  );
}
