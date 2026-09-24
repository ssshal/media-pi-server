import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
// The player's stylesheets have to land before the app's own: index.css
// re-themes the player by overriding its custom properties, and those overrides
// only win if they arrive later in the bundle. Ordering them here, ahead of App,
// keeps that true whatever the app's own import graph grows into.
import "@vidstack/react/player/styles/default/theme.css";
import "@vidstack/react/player/styles/default/layouts/video.css";
import App from "./App";
import "./index.css";

// Restore the saved accent and Lite-mode preference before first paint so the
// theme never visibly flashes from amber to something else.
const accent = localStorage.getItem("ac_accent");
if (accent) document.documentElement.dataset.accent = accent;
if (localStorage.getItem("ac_lite") === "true") document.documentElement.dataset.lite = "true";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
