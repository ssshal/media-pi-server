import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Page, PageRoute, SiteChrome } from "./App";

import Home from "./pages/Home";
import Browse from "./pages/Browse";
import Detail from "./pages/Detail";
import Watch from "./pages/Watch";
import Watchlist from "./pages/Watchlist";
import NotFound from "./pages/NotFound";
import AdminGate from "./pages/admin/AdminGate";
import Dashboard from "./pages/admin/Dashboard";
import Library from "./pages/admin/Library";
import Upload from "./pages/admin/Upload";
import EditMovie from "./pages/admin/EditMovie";
import Settings from "./pages/admin/Settings";
import CarouselPanel from "./pages/admin/CarouselPanel";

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
  // Browse reads `q`, `genre` and `sort` straight off the URL. Declaring them
  // keeps them in the URL across navigation instead of being dropped. The keys
  // are optional so links can set one without having to supply all three.
  validateSearch: (
    search: Record<string, unknown>
  ): { q?: string; genre?: string; sort?: string } => ({
    q: typeof search.q === "string" && search.q ? search.q : undefined,
    genre: typeof search.genre === "string" && search.genre ? search.genre : undefined,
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

// --------------------------------------------------------------------- router

const routeTree = rootRoute.addChildren([
  siteRoute.addChildren([
    indexRoute,
    browseRoute,
    movieRoute,
    watchlistRoute,
    adminRoute.addChildren([
      adminIndexRoute,
      adminLibraryRoute,
      adminUploadRoute,
      adminCarouselRoute,
      adminInboxRoute,
      adminMovieRoute,
      adminSettingsRoute
    ])
  ]),
  watchRoute
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}