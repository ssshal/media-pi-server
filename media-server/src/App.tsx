import { Route, Routes, useLocation } from "react-router-dom";
import { motion } from "framer-motion";
import Aurora from "./components/Aurora";
import Header from "./components/Header";
import { SiteProvider } from "./lib/site";
import Home from "./pages/Home";
import Browse from "./pages/Browse";
import Detail from "./pages/Detail";
import Watch from "./pages/Watch";
import Watchlist from "./pages/Watchlist";
import NotFound from "./pages/NotFound";
import AdminGate from "./pages/admin/AdminGate";

/**
 * Cross-fade + lift as a route comes in. Cheap, and it makes navigation feel
 * filmic.
 *
 * This is deliberately an ENTER-only animation. It used to be paired with an
 * `exit` variant driven by AnimatePresence around the route tree, and that
 * combination is what caused the "black screen" bug — see the note on the
 * <Routes> block below.
 */
function Page({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
    >
      {children}
    </motion.div>
  );
}

export default function App() {
  const location = useLocation();
  const isPlayerRoute = location.pathname.startsWith("/watch/");

  /*
   * The player gets the whole window — no header, no aurora, no scroll — so it
   * is cut out here rather than nested inside the site chrome.
   *
   * It still has to be rendered *through* <Routes>, though. `useParams()` reads
   * the parameters of a matched route, and a bare <Watch /> has no match above
   * it: it received no slug at all and sat on its own loading state forever.
   */
  if (isPlayerRoute) {
    return (
      <div style={{ position: "fixed", inset: 0, zIndex: 99999, background: "#000", color: "#fff" }}>
        <Routes>
          <Route path="/watch/:slug" element={<Watch />} />
          <Route path="*" element={<Page><NotFound /></Page>} />
        </Routes>
      </div>
    );
  }

  return (
    <SiteProvider>
      <div className="grain relative min-h-full">
        <Aurora />
        <Header />
        <main className="relative z-10 pb-24">
          {/*
            The route tree is rendered WITHOUT AnimatePresence on purpose, and
            that is the fix for the "black screen" bug.

            The previous version was:

              <AnimatePresence mode="wait">
                <Routes location={location} key={location.pathname}>

            With `mode="wait"` the incoming route is not mounted until the
            outgoing one has finished its exit animation. That exit never
            completed: the old page stayed parked in the DOM carrying its
            `initial` style (`opacity: 0; transform: translateY(12px)`) and the
            new route was never mounted at all.

            That produced the exact half-state that was reported: the URL and
            the history DID change — pushState/popstate fire, so the Back button
            and the swipe gesture both "work" and the address bar updates — but
            the view never swapped, so the screen kept showing the previous
            frame until a manual refresh rebuilt the tree from scratch. On the
            player route the parked frame is the black player shell, which is
            why it read as a video/black-screen problem rather than a routing
            one, and why it only ever appeared on the LAST route of a tree:
            that is the route with nothing after it to trigger another
            transition.

            Rendering the routes directly removes the dependency on an exit
            animation finishing. The `Page` wrapper still animates in, so the
            filmic transition survives; only the outgoing half is gone.
            `key` is kept so navigating between two films replays the entrance.
          */}
          <Routes location={location} key={location.pathname}>
            <Route path="/" element={<Page><Home /></Page>} />
            <Route path="/browse" element={<Page><Browse /></Page>} />
            <Route path="/movie/:slug" element={<Page><Detail /></Page>} />
            <Route path="/watchlist" element={<Page><Watchlist /></Page>} />
            <Route path="/admin/*" element={<AdminGate />} />
            <Route path="*" element={<Page><NotFound /></Page>} />
          </Routes>
        </main>
      </div>
    </SiteProvider>
  );
}
