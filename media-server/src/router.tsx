import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Page, PageRoute, SiteChrome } from "./App";

import Home from "./pages/Home";
import Browse from "./pages/Browse";
import Detail from "./pages/Detail";
import Watch from "./pages/Watch";
import Watchlist from "./pages/Watchlist";
import Music from "./pages/Music";
import TrackPage from "./pages/Track";
import Books from "./pages/Books";
import BookReader from "./pages/BookReader";
import NotFound from "./pages/NotFound";
import AdminGate from "./pages/admin/AdminGate";
import Dashboard from "./pages/admin/Dashboard";
import ServerStatus from "./pages/admin/ServerStatus";
import Library from "./pages/admin/Library";
import Upload from "./pages/admin/Upload";
import EditMovie from "./pages/admin/EditMovie";
import Settings from "./pages/admin/Settings";
import CarouselPanel from "./pages/admin/CarouselPanel";
import CategoriesPanel from "./pages/admin/CategoriesPanel";
import AdsPanel from "./pages/admin/AdsPanel";
import MusicPanel from "./pages/admin/MusicPanel";
import BooksPanel from "./pages/admin/BooksPanel";

/** Wraps a page in the keyed entrance animation, matching the old route tree. */
const page = (node: ReactNode) => () => <PageRoute>{node}</PageRoute>;

/** Small wrapper so the inbox route can stay a one-liner, as it was before. */
function Inbox2() {
  return <Upload defaultTab="inbox" />;
}

// --------------------------------------------------------------------- routes

const rootRoute = createRootRoute({
  component: () => <Outlet />,

  /*
   * An unmatched path has no matched route to render, so this sits at the root
   * rather than inside the tree. It still renders the site chrome and the keyed
   * page animation, so a 404 looks exactly as it did before.
   */
  notFoundComponent: () => (
    <SiteChrome>
      <Page>
        <NotFound />
      </Page>
    </SiteChrome>
  )
});

/*
 * Pathless layout route for everything that wears the site chrome. Because it
 * contributes no path *segment*, its children keep the absolute URLs they had in
 * the react-router tree — /browse, /admin/library and so on.
 *
 * Note: a pathless route still contributes its `id` to the *route ids*. So
 * `from` lookups inside this subtree read "/site/browse", "/site/movie/$slug",
 * "/site/admin/movie/$id". The `to` props and the URLs are unprefixed.
 */
const siteRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "site",
  component: SiteChrome
});

const indexRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/",
  component: page(<Home />)
});

const browseRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/browse",
  // Browse reads `q`, `genre`, `category` and `sort` straight off the URL.
  // Declaring them keeps them in the URL across navigation instead of being
  // dropped. The keys are optional so links can set one without having to supply
  // all four.
  //
  // `category` is the owner's own filing (round 9) and is deliberately NOT the
  // same key as `genre`, which is TMDB's: they are separate filters and a viewer
  // can use both at once.
  validateSearch: (
    search: Record<string, unknown>
  ): { q?: string; genre?: string; category?: string; sort?: string } => ({
    q: typeof search.q === "string" && search.q ? search.q : undefined,
    genre: typeof search.genre === "string" && search.genre ? search.genre : undefined,
    category: typeof search.category === "string" && search.category ? search.category : undefined,
    sort: typeof search.sort === "string" && search.sort ? search.sort : undefined
  }),
  component: page(<Browse />)
});

const movieRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/movie/$slug",
  component: page(<Detail />)
});

const watchlistRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/watchlist",
  component: page(<Watchlist />)
});

/*
 * Music. The list is an ordinary site page — it wants the header and the search
 * box — while the player mirrors `/music/$id` as its own route so a song can be
 * linked to, bookmarked and reloaded directly.
 */
const musicRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/music",
  component: page(<Music />)
});

const trackRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/music/$id",
  component: page(<TrackPage />)
});

const booksRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/books",
  component: page(<Books />)
});

// --------------------------------------------------------------- admin subtree

const adminRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: "/admin",
  component: AdminGate
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  component: Dashboard
});

/*
 * Server status — what the Pi is doing, as opposed to what is in the library
 * (round 11). Its own route rather than a tab on the Dashboard: the two answer
 * different questions and share no component.
 */
const adminStatusRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "status",
  component: ServerStatus
});

const adminLibraryRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "library",
  component: Library
});

const adminUploadRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "upload",
  component: Upload
});

const adminCarouselRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "carousel",
  component: CarouselPanel
});

const adminCategoriesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "categories",
  component: CategoriesPanel
});

const adminMusicRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "music",
  component: MusicPanel
});

const adminBooksRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "books",
  component: BooksPanel
});

const adminAdsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "ads",
  component: AdsPanel
});

const adminInboxRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "inbox",
  component: Inbox2
});

const adminMovieRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "movie/$id",
  component: EditMovie
});

const adminSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "settings",
  component: Settings
});

// ------------------------------------------------------------------ the player

/*
 * The player gets the whole window — no header, no aurora, no scroll — so it is
 * a sibling of the site layout rather than a child of it. The old version had
 * to branch on `location.pathname.startsWith("/watch/")` to achieve this;
 * matching a separate route expresses the same thing structurally.
 *
 * It still has to be a real route: `useParams()` reads the parameters of a
 * matched route, and a bare <Watch /> has no match above it — it received no
 * slug at all and sat on its own loading state forever.
 */
const watchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/watch/$slug",
  component: () => (
    <div style={{ position: "fixed", inset: 0, zIndex: 99999, background: "#000", color: "#fff" }}>
      <Watch />
    </div>
  )
});

/*
 * The reader gets the window too, but it is a page rather than a takeover: it
 * renders its own small bar and fills the rest with the document. Being outside
 * the site layout means the sticky header and the aurora are not competing with
 * a 300-page PDF for space, and an iframe that fills `h-screen` behaves the same
 * on a phone and on a desktop.
 */
const bookReaderRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id",
  component: BookReader
});

// --------------------------------------------------------------------- router

const routeTree = rootRoute.addChildren([
  siteRoute.addChildren([
    indexRoute,
    browseRoute,
    movieRoute,
    watchlistRoute,
    musicRoute,
    trackRoute,
    booksRoute,
    adminRoute.addChildren([
      adminIndexRoute,
      adminStatusRoute,
      adminLibraryRoute,
      adminUploadRoute,
      adminCarouselRoute,
      adminCategoriesRoute,
      adminAdsRoute,
      adminMusicRoute,
      adminBooksRoute,
      adminInboxRoute,
      adminMovieRoute,
      adminSettingsRoute
    ])
  ]),
  watchRoute,
  bookReaderRoute
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}