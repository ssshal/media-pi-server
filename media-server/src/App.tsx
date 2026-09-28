import { motion } from "framer-motion";
import { Outlet, useRouterState } from "@tanstack/react-router";
import Aurora from "./components/Aurora";
import Header from "./components/Header";

/**
 * Cross-fade + lift as a route comes in. Cheap, and it makes navigation feel
 * filmic.
 *
 * This is deliberately an ENTER-only animation. It used to be paired with an
 * `exit` variant driven by AnimatePresence around the route tree, and that
 * combination is what caused the "black screen" bug — see the note below.
 */
export function Page({ children }: { children: React.ReactNode }) {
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

/**
 * Wraps a page in the entrance animation, keyed by pathname.
 *
 * The key is the important half: without it, navigating between two films
 * re-renders the same route component in place and the entrance never replays.
 * The react-router version got this from `key` on <Routes>; TanStack matches
 * routes rather than elements, so the key is applied here instead.
 */
export function PageRoute({ children }: { children: React.ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return <Page key={pathname}>{children}</Page>;
}

/**
 * The public site chrome.
 *
 * This is a layout route, so its children come through <Outlet>. Passing
 * `children` explicitly covers the not-found case, which renders outside the
 * matched tree.
 *
 * History worth keeping: the route tree is rendered WITHOUT AnimatePresence on
 * purpose, and that is the fix for the "black screen" bug.
 *
 * The previous version was:
 *
 *   <AnimatePresence mode="wait">
 *     <Routes location={location} key={location.pathname}>
 *
 * With `mode="wait"` the incoming route is not mounted until the outgoing one
 * has finished its exit animation. That exit never completed: the old page
 * stayed parked in the DOM carrying its `initial` style (`opacity: 0;
 * transform: translateY(12px)`) and the new route was never mounted at all.
 *
 * That produced the exact half-state that was reported: the URL and the history
 * DID change — pushState/popstate fire, so the Back button and the swipe gesture
 * both "work" and the address bar updates — but the view never swapped, so the
 * screen kept showing the previous frame until a manual refresh rebuilt the tree
 * from scratch. On the player route the parked frame is the black player shell,
 * which is why it read as a video/black-screen problem rather than a routing
 * one, and why it only ever appeared on the LAST route of a tree: that is the
 * route with nothing after it to trigger another transition.
 *
 * TanStack has no exit-animation phase in the route tree at all, so the failure
 * mode above cannot recur here. The `Page` entrance animation is unchanged.
 */
export function SiteChrome({ children }: { children?: React.ReactNode }) {
  // The site settings are provided at the root, in main.tsx, so that the routes
  // outside this chrome — the player and the reader — read them too.
  return (
    <div className="grain relative min-h-full">
      <Aurora />
      <Header />
      <main className="relative z-10 pb-24">{children ?? <Outlet />}</main>
    </div>
  );
}