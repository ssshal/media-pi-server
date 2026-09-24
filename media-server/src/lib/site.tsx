import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import type { SiteConfig } from "./types";

const DEFAULT: SiteConfig = { siteName: "Amber Cinema", accent: "amber", tmdbEnabled: false, allowDownloads: false };

const SiteContext = createContext<{ config: SiteConfig; reload: () => void }>({
  config: DEFAULT,
  reload: () => {}
});

export function SiteProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<SiteConfig>(DEFAULT);

  const load = () => {
    api.config()
      .then((c) => {
        setConfig(c);
        document.documentElement.dataset.accent = c.accent;
      })
      .catch(() => { /* keep the default branding if the API is unreachable */ });
  };

  useEffect(load, []);
  return <SiteContext.Provider value={{ config, reload: load }}>{children}</SiteContext.Provider>;
}

export const useSite = () => useContext(SiteContext);
