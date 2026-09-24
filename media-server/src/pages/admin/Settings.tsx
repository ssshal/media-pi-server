import { useEffect, useState } from "react";
import { Check, Loader2, Palette, Info } from "lucide-react";
import Glass from "../../components/Glass";
import { api } from "../../lib/api";
import { useSite } from "../../lib/site";

const ACCENTS = [
  { key: "amber", label: "Amber", swatch: "linear-gradient(135deg,#f5a524,#ff7a45)" },
  { key: "violet", label: "Violet", swatch: "linear-gradient(135deg,#8b5cf6,#d946ef)" },
  { key: "cyan", label: "Cyan", swatch: "linear-gradient(135deg,#22d3ee,#6366f1)" },
  { key: "crimson", label: "Crimson", swatch: "linear-gradient(135deg,#f43f5e,#fb923c)" }
];

export default function Settings() {
  const { config, reload } = useSite();
  const [siteName, setSiteName] = useState(config.siteName);
  const [accent, setAccent] = useState(config.accent);
  const [allowDownloads, setAllowDownloads] = useState(config.allowDownloads ? "true" : "false");
  const [tmdbEnabled, setTmdbEnabled] = useState(config.tmdbEnabled);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.admin.settings().then((s) => {
      if (s.site_name) setSiteName(s.site_name);
      if (s.accent) setAccent(s.accent);
      if (s.allow_downloads) setAllowDownloads(s.allow_downloads);
    }).catch(() => {});
    api.admin.me().then((m) => setTmdbEnabled(m.tmdbEnabled)).catch(() => {});
  }, []);

  // Live-preview the accent as it is selected.
  const previewAccent = (key: string) => {
    setAccent(key);
    document.documentElement.dataset.accent = key;
  };

  const save = async () => {
    setSaving(true);
    try {
      await api.admin.saveSettings({ site_name: siteName, accent, allow_downloads: allowDownloads });
      setSaved(true);
      reload();
      setTimeout(() => setSaved(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const field =
    "w-full rounded-[14px] border border-stroke bg-white/[0.04] px-4 py-2.5 text-[13px] text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40";
  const label = "mb-1.5 block font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint";

  return (
    <div className="space-y-4">
      <Glass className="p-6">
        <h2 className="font-display text-xl">Appearance</h2>
        <p className="mt-1 text-[13px] text-ink-dim">The accent colour is applied across the whole site.</p>

        <div className="mt-5">
          <span className={label}><Palette className="mr-1.5 inline h-3 w-3" />Accent</span>
          <div className="flex flex-wrap gap-3">
            {ACCENTS.map((a) => (
              <button
                key={a.key}
                onClick={() => previewAccent(a.key)}
                className={`flex items-center gap-3 rounded-[16px] border px-4 py-3 transition ${
                  accent === a.key ? "border-accent/60 bg-accent/10" : "border-stroke hover:border-stroke-hi"
                }`}
              >
                <span className="h-7 w-7 rounded-full" style={{ background: a.swatch }} />
                <span className="text-[13px] text-ink">{a.label}</span>
                {accent === a.key && <Check className="h-3.5 w-3.5 text-accent" />}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5">
          <span className={label}>Site name</span>
          <input value={siteName} onChange={(e) => setSiteName(e.target.value)} className={field} />
        </div>

        <div className="mt-5">
          <span className={label}>Downloads</span>
          <select value={allowDownloads} onChange={(e) => setAllowDownloads(e.target.value)} className={field}>
            <option value="false">Streaming only (recommended)</option>
            <option value="true">Allow viewers to download originals</option>
          </select>
        </div>

        <button
          onClick={() => void save()}
          disabled={saving}
          className="accent-glow mt-6 inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 px-6 py-3 text-[13px] font-semibold text-void disabled:opacity-40"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? <Check className="h-3.5 w-3.5" /> : null}
          {saved ? "Saved" : "Save settings"}
        </button>
      </Glass>

      <Glass className="p-6">
        <h2 className="font-display text-xl">Metadata</h2>
        <div className="mt-4 flex items-start gap-3 rounded-[14px] bg-white/[0.03] px-4 py-3">
          <span className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${tmdbEnabled ? "bg-success" : "bg-ink-faint"}`} />
          <div className="text-[13px]">
            <p className="text-ink">TMDB auto-fill is {tmdbEnabled ? "enabled" : "disabled"}</p>
            <p className="mt-1 text-ink-dim">
              {tmdbEnabled
                ? "Enter a TMDB id while uploading and the poster, synopsis, genres and cast are fetched automatically."
                : "Set TMDB_API_KEY in your .env and restart the container to enable automatic metadata and cast."}
            </p>
          </div>
        </div>
      </Glass>

      <Glass className="p-6">
        <h2 className="font-display text-xl">Security & deployment</h2>
        <div className="mt-4 flex items-start gap-3 rounded-[14px] border border-warn/25 bg-warn/10 px-4 py-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          <div className="text-[12px] leading-relaxed text-ink-dim">
            <p className="text-warn">The admin password lives in the environment, not the database.</p>
            <p className="mt-1.5">
              Change <span className="font-mono text-ink">ADMIN_PASSWORD</span> and{" "}
              <span className="font-mono text-ink">SESSION_SECRET</span> in your{" "}
              <span className="font-mono text-ink">.env</span> file, then restart the container:
            </p>
            <p className="mt-2 font-mono text-[11px] text-accent">docker compose up -d --force-recreate</p>
            <p className="mt-2">
              Public viewers never authenticate. Only this admin area is protected.
            </p>
          </div>
        </div>
      </Glass>
    </div>
  );
}
