import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
// The player's stylesheets have to land before the app's own: index.css
// re-themes the player by overriding its custom properties, and those overrides
// only win if they arrive later in the bundle. Ordering them here, ahead of the
// router, keeps that true whatever the app's own import graph grows into.
import "@vidstack/react/player/styles/default/theme.css";
import "@vidstack/react/player/styles/default/layouts/video.css";
import { router } from "./router";
import "./index.css";
import { restorePreferences } from "./lib/theme";
import { SiteProvider } from "./lib/site";

// Restore the last theme, accent and Lite-mode preference before first paint, so
// the site never visibly flashes from the default look to the chosen one. The
// server's values take over as soon as /api/config answers.
restorePreferences();
if (localStorage.getItem("ac_lite") === "true") document.documentElement.dataset.lite = "true";

/*
 * The site settings wrap the router rather than the site chrome.
 *
 * They used to be provided by the chrome layout, which meant every route
 * outside it — the film player and the book reader, both of which deliberately
 * take the whole window — read the context's *defaults* instead of the owner's
 * settings. Nothing noticed until the download buttons, which are switched on
 * and off by exactly one of those settings: on those two routes the button would
 * have stayed hidden whatever the admin chose.
 */
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SiteProvider>
      <RouterProvider router={router} />
    </SiteProvider>
  </React.StrictMode>
);
