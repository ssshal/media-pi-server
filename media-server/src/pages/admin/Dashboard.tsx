import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { Film, HardDrive, Eye, Clock, Radio, AlertTriangle, Loader2, Sparkles } from "lucide-react";
import Glass from "../../components/Glass";
import { api, artworkUrl } from "../../lib/api";
import type { AdminStats } from "../../lib/types";
import { formatBytes } from "../../lib/format";

/** Counts up on mount — a small piece of instrument-panel theatre. */
function useCountUp(target: number, durationMs = 900) {
  const [value, setValue] = useState(0);
  const frame = useRef<number>(0);
  useEffect(() => {
    const start = performance.now();
    const animate = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      // ease-out cubic — settles rather than stopping dead
      setValue(target * (1 - Math.pow(1 - t, 3)));
      if (t < 1) frame.current = requestAnimationFrame(animate);
    };
    frame.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame.current);
  }, [target, durationMs]);
  return value;
}

function StatTile({ icon, label, value, suffix, accent = false }: {
  icon: React.ReactNode; label: string; value: number; suffix?: string; accent?: boolean;
}) {
  const animated = useCountUp(value);
  const display = value >= 1000 ? Math.round(animated).toLocaleString() : animated.toFixed(value % 1 === 0 ? 0 : 1);
  return (
    <Glass className="p-5">
      <div className="flex items-start justify-between">
        <span className={`grid h-9 w-9 place-items-center rounded-xl ${accent ? "bg-accent/15 text-accent" : "bg-fill-strong text-ink-dim"}`}>
          {icon}
        </span>
      </div>
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-faint">{label}</p>
      <p className={`mt-1 font-display text-3xl leading-none ${accent ? "text-accent" : "text-ink"}`}>
        {display}<span className="ml-1 text-base text-ink-faint">{suffix}</span>
      </p>
    </Glass>
  );
}

function DiskRing({ used, total }: { used: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, used / total) : 0;
  const circumference = 2 * Math.PI * 42;
  return (
    <div className="relative grid h-[116px] w-[116px] shrink-0 place-items-center">
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <circle cx="50" cy="50" r="42" fill="none" stroke="var(--color-track)" strokeWidth="7" />
        <motion.circle
          cx="50" cy="50" r="42" fill="none"
          stroke="url(#diskGrad)" strokeWidth="7" strokeLinecap="round"
          strokeDasharray={circumference}
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: circumference * (1 - ratio) }}
          transition={{ duration: 1.1, ease: [0.22, 1, 0.36, 1] }}
        />
        <defs>
          <linearGradient id="diskGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--color-accent)" />
            <stop offset="100%" stopColor="var(--color-accent-2)" />
          </linearGradient>
        </defs>
      </svg>
      <div className="absolute text-center">
        <p className="font-display text-xl leading-none">{(ratio * 100).toFixed(0)}%</p>
        <p className="mt-0.5 font-mono text-[9px] text-ink-faint">USED</p>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<{ count: number; viewers: { deviceKey: string; title: string; minutes: number }[] }>({
    count: 0, viewers: []
  });

  useEffect(() => {
    const load = () => api.admin.stats().then(setStats).catch((e) => setError(e.message));
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, []);

  // Live viewer feed. Cookies ride along on the same origin automatically.
  useEffect(() => {
    const source = new EventSource("/api/admin/activity/stream");
    source.onmessage = (event) => {
      try { setLive(JSON.parse(event.data)); } catch { /* ignore malformed frame */ }
    };
    return () => source.close();
  }, []);

  if (error) return <Glass className="p-8 text-sm text-danger">{error}</Glass>;
  if (!stats) {
    return (
      <div className="grid h-64 place-items-center">
        <Loader2 className="h-7 w-7 animate-spin text-accent" />
      </div>
    );
  }

  const used = Math.max(0, stats.diskTotalBytes - stats.diskFreeBytes);

  return (
    <div className="space-y-5">
      {/*
       * ⚠️ Container queries (`@2xl:`), not viewport ones (`xl:`). The admin
       * content is a column that the left rail has already narrowed by 268px,
       * so `xl:` (1280px of *window*) fires when the column here is only 992px
       * — and `lg:` fires at the exact moment the rail appears and the column
       * gets *narrower*. These fire on the space the tiles actually have.
       */}
      <div className="grid gap-4 @sm:grid-cols-2 @2xl:grid-cols-4">
        <StatTile icon={<Film className="h-4 w-4" />} label="Films" value={stats.total} accent />
        <StatTile icon={<HardDrive className="h-4 w-4" />} label="Library size" value={stats.libraryBytes / 1e9} suffix="GB" />
        <StatTile icon={<Eye className="h-4 w-4" />} label="Total views" value={stats.views} />
        <StatTile icon={<Clock className="h-4 w-4" />} label="Runtime" value={stats.runtimeHours} suffix="h" />
      </div>

      {stats.needsConversion > 0 && (
        <Glass className="border-warn/30 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
            <div className="text-[13px] text-warn">
              <span className="font-semibold">{stats.needsConversion}</span> film{stats.needsConversion === 1 ? "" : "s"} use
              a format browsers may not play directly. Open the library and queue a conversion.
            </div>
          </div>
        </Glass>
      )}

      {/* ⚠️ `@4xl` (896px of column), not `lg` (1024px of window): at a 1024px
          window the column is 736px, and three columns there squeezed the
          storage ring and its labels into a 229px panel. Stacked is correct
          until the column can genuinely hold three. */}
      <div className="grid gap-5 @4xl:grid-cols-3">
        {/* storage */}
        <Glass className="p-6 @4xl:col-span-1">
          <h2 className="font-display text-lg">Storage</h2>
          <div className="mt-5 flex items-center gap-5">
            <DiskRing used={used} total={stats.diskTotalBytes} />
            <div className="min-w-0 text-[13px]">
              <p className="text-ink">{formatBytes(used)} <span className="text-ink-faint">used</span></p>
              <p className="mt-1 text-ink-dim">{formatBytes(stats.diskFreeBytes)} free</p>
              <Link to="/admin/upload" className="mt-3 inline-block text-[12px] text-accent hover:underline">
                Add a film →
              </Link>
            </div>
          </div>
        </Glass>

        {/* live viewers */}
        <Glass className="p-6 @4xl:col-span-2">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${live.count > 0 ? "live-dot bg-success" : "bg-ink-faint"}`} />
            <h2 className="font-display text-lg">Watching right now</h2>
            <span className="ml-auto font-mono text-2xl text-accent">{live.count}</span>
          </div>

          {live.viewers.length === 0 ? (
            <p className="mt-4 text-[13px] text-ink-faint">Nobody is streaming at the moment.</p>
          ) : (
            <div className="mt-4 space-y-2">
              {live.viewers.map((v) => (
                <div key={v.deviceKey} className="flex items-center gap-3 rounded-[14px] bg-fill-soft px-4 py-2.5">
                  <Radio className="h-3.5 w-3.5 text-success" />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{v.title}</span>
                  <span className="font-mono text-[11px] text-ink-faint">{v.minutes}m</span>
                  <span className="font-mono text-[10px] text-ink-faint">{v.deviceKey}</span>
                </div>
              ))}
            </div>
          )}
          <p className="mt-4 font-mono text-[10px] text-ink-faint">
            Identified by anonymous device keys — no accounts, no personal data.
          </p>
        </Glass>
      </div>

      {/* jobs */}
      {stats.jobs.length > 0 && (
        <Glass className="p-6">
          <h2 className="font-display text-lg">Conversion queue</h2>
          <div className="mt-4 space-y-3">
            {stats.jobs.map((job) => (
              <div key={job.id}>
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-ink-dim">Job #{job.id} · film {job.movie_id}</span>
                  <span className="font-mono text-[11px] text-ink-faint">
                    {job.status}{job.status === "running" ? ` · ${job.progress.toFixed(0)}%` : ""}
                  </span>
                </div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-track">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-all duration-700"
                    style={{ width: `${job.status === "done" ? 100 : job.progress}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </Glass>
      )}

      {/* recent */}
      {stats.recent.length > 0 && (
        <Glass className="p-6">
          <h2 className="font-display text-lg">Recently added</h2>
          {/*
           * ⚠️ Sized against the column, not the window. As `lg:grid-cols-8`
           * this gave 74px poster cards at a 1024px window (column: 726px),
           * 94px at 1180px and 106px at 1280px — a poster is unreadable below
           * roughly 130px. Every step below keeps the card at or above that,
           * measured, and 8 columns now arrive when the column can truly hold
           * eight rather than as soon as the window says `lg`.
           */}
          <div className="mt-4 grid grid-cols-2 gap-3 @sm:grid-cols-4 @3xl:grid-cols-5 @5xl:grid-cols-6 @6xl:grid-cols-8">
            {stats.recent.map((m) => (
              <Link key={m.id} to="/admin/movie/$id" params={{ id: String(m.id) }} className="group">
                <div className="overflow-hidden rounded-[12px] border border-stroke">
                  {m.poster_path
                    ? <img src={artworkUrl(m, "poster")!} alt={m.title} className="aspect-[2/3] w-full object-cover transition group-hover:scale-105" />
                    : <div className="grid aspect-[2/3] w-full place-items-center bg-void-3"><Sparkles className="h-4 w-4 text-ink-faint" /></div>}
                </div>
                <p className="mt-1.5 truncate text-[12px] text-ink-dim group-hover:text-accent">{m.title}</p>
              </Link>
            ))}
          </div>
        </Glass>
      )}
    </div>
  );
}
