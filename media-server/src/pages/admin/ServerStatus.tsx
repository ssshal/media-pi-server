import { useEffect, useMemo, useState } from "react";
import {
  Activity, Clock, Cpu, HardDrive, Layers, MemoryStick, Radio, RefreshCw, Server, Thermometer
} from "lucide-react";
import Glass from "../../components/Glass";
import ErrorState from "../../components/ErrorState";
import { BlockSkeleton } from "../../components/Skeletons";
import LineChart from "../../components/charts/LineChart";
import BarChart from "../../components/charts/BarChart";
import Donut from "../../components/charts/Donut";
import Gauge from "../../components/charts/Gauge";
import Sparkline from "../../components/charts/Sparkline";
import { formatBytes } from "../../lib/format";
import { api } from "../../lib/api";
import type { ServerHistory, ServerHistoryWindow, ServerStatus } from "../../lib/types";
import { formatUptime, hourLabel, timeLabel } from "../../components/charts/axis";

/**
 * Server status — what the Pi is actually doing (round 11).
 *
 * The Dashboard answers *how big is the library*; this page answers *how hard is
 * the box working*. They share no component, deliberately.
 *
 * Two lifetimes of data meet here, and they are not interchangeable:
 *
 *   - **live** — a Server-Sent Events feed of one reading every five seconds,
 *     kept in the bounded `liveSeries` buffer below and **never persisted**;
 *   - **history** — one-minute samples out of SQLite, fetched once and refetched
 *     every five minutes.
 *
 * ⚠️ Every reading the server could not take arrives as `null` with `available:
 * false`. It is rendered as `—` with a reason, **never as a zero**: `0 °C` is a
 * claim about a frozen Pi and `0%` about an idle one, and neither is "unknown".
 *
 * See the project vault, `architecture/05-server-metrics.md`.
 */

/** Ten minutes at five seconds — the same span the server's own live ring keeps. */
const LIVE_POINTS = 120;
const HISTORY_REFRESH_MS = 5 * 60_000;

const WINDOW_LABELS: { key: ServerHistoryWindow; label: string }[] = [
  { key: "live", label: "Live" },
  { key: "1h", label: "1h" },
  { key: "24h", label: "24h" }
];

type LiveReading = { t: number; cpuPct: number | null; memPct: number | null };

// ------------------------------------------------------------------- pieces

function Tile({
  icon,
  label,
  value,
  sub,
  tone = "plain",
  meter,
  wide = false
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  tone?: "plain" | "accent";
  /** `null` draws no bar at all — there is nothing to draw. */
  meter?: { pct: number; color: string } | null;
  wide?: boolean;
}) {
  return (
    <Glass className="p-5">
      <div className="flex items-start justify-between">
        <span
          className={`grid h-9 w-9 place-items-center rounded-xl ${
            tone === "accent" ? "bg-accent/15 text-accent" : "bg-fill-strong text-ink-dim"
          }`}
        >
          {icon}
        </span>
      </div>
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-faint">{label}</p>
      <p
        className={`mt-1 leading-none ${
          wide ? "font-display text-2xl" : "font-display text-3xl"
        } ${tone === "accent" ? "text-accent" : "text-ink"}`}
      >
        {value}
      </p>
      <p className="mt-1.5 truncate text-[11px] text-ink-faint">{sub}</p>

      {meter && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-track">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{ width: `${Math.min(100, Math.max(0, meter.pct))}%`, background: meter.color }}
          />
        </div>
      )}
    </Glass>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-stroke py-2 last:border-0">
      <span className="text-[12px] text-ink-dim">{label}</span>
      <span className="truncate font-mono text-[11px] text-ink">{value}</span>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">{label}</p>
      <p className="mt-0.5 font-mono text-[13px] text-ink">{value}</p>
    </div>
  );
}

// --------------------------------------------------------------------- page

export default function ServerStatus() {
  const [snapshot, setSnapshot] = useState<ServerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<ServerHistoryWindow>("24h");
  const [history, setHistory] = useState<ServerHistory | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  /** Always the 24-hour series, whatever window the chart is showing. */
  const [daily, setDaily] = useState<ServerHistory | null>(null);
  const [liveSeries, setLiveSeries] = useState<LiveReading[]>([]);

  // The first reading. ⚠️ For the few milliseconds between boot and the first
  // collector tick the server answers 503 rather than a page of zeroes, so this
  // retries briefly instead of showing an error.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const attempt = async (tryNumber: number) => {
      try {
        const next = await api.admin.system.snapshot();
        if (!cancelled) setSnapshot(next);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        if (tryNumber < 10 && /collector/i.test(message)) {
          timer = window.setTimeout(() => void attempt(tryNumber + 1), 1000);
          return;
        }
        setError(message);
      }
    };

    void attempt(0);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  // The live feed. Cookies ride along on the same origin automatically, exactly
  // as they do for the dashboard's live-viewer widget.
  useEffect(() => {
    const source = new EventSource("/api/admin/system/stream");
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as ServerStatus;
        setSnapshot(payload);
        setLiveSeries((current) => {
          const next = [...current, { t: payload.now, cpuPct: payload.cpu.usagePct, memPct: payload.memory.usedPct }];
          // ⚠️ Bounded on purpose. An unbounded array pushed to every five seconds
          // is a memory leak in a tab left open overnight, and it would present as
          // this page "getting slow" rather than as a bug.
          return next.length > LIVE_POINTS ? next.slice(next.length - LIVE_POINTS) : next;
        });
      } catch {
        /* a malformed frame is not worth tearing the page down for */
      }
    };
    return () => source.close();
  }, []);

  // The selected window's history. ⚠️ Refetched on its own slow cadence — the SSE
  // frames feed the tiles and the sparklines, never this series: appending
  // five-second readings into a 24-hour chart would gradually corrupt its axis.
  useEffect(() => {
    let cancelled = false;
    setHistory(null);
    setHistoryError(null);

    const load = () =>
      api.admin.system
        .history(range)
        .then((next) => {
          if (!cancelled) setHistory(next);
        })
        .catch((err: Error) => {
          if (!cancelled) setHistoryError(err.message);
        });

    void load();
    const timer = window.setInterval(load, HISTORY_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [range]);

  // The hourly bars always want 24 hours behind them, whatever the chart shows.
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api.admin.system
        .history("24h")
        .then((next) => {
          if (!cancelled) setDaily(next);
        })
        .catch(() => {
          /* the trend chart already reports a history failure; do not repeat it */
        });
    void load();
    const timer = window.setInterval(load, HISTORY_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  /**
   * Twenty-four hourly slots ending with the current hour.
   *
   * ⚠️ Built as fixed slots rather than by grouping whatever points exist, so an
   * hour with no readings is an **empty slot** in its correct place instead of
   * being silently dropped — which would quietly slide the evening's peak to a
   * different hour.
   */
  const hourly = useMemo(() => {
    if (!daily) return [];
    // ⚠️ `Date.now() / 3_600_000` is already "hours since the epoch" — dividing
    // that by 1000 as well put every slot in January 1970, so no reading ever fell
    // inside one and the chart stayed permanently empty while the API was
    // returning perfectly good data. Caught by opening the page, not by the types.
    const currentHour = Math.floor(Date.now() / 3_600_000) * 3600;
    const slots = Array.from({ length: 24 }, (_, i) => currentHour - (23 - i) * 3600);

    return slots.map((start) => {
      const readings = daily.points
        .filter((p) => p.t >= start && p.t < start + 3600)
        .map((p) => p.cpuPct)
        .filter((v): v is number => v !== null);

      return {
        label: hourLabel(start),
        detail: `${hourLabel(start)}–${hourLabel(start + 3600)}`,
        value: readings.length > 0 ? readings.reduce((a, b) => a + b, 0) / readings.length : null
      };
    });
  }, [daily]);

  if (error) return <ErrorState message={error} hint="GET /api/admin/system failed" />;
  if (!snapshot) {
    return (
      <div className="space-y-5">
        <BlockSkeleton className="h-24" />
        <div className="grid gap-4 @sm:grid-cols-2 @2xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <BlockSkeleton key={i} className="h-40" />)}
        </div>
        <BlockSkeleton className="h-72" />
      </div>
    );
  }

  const { cpu, memory, storage, thermal, host, container, collector } = snapshot;

  const cpuReading =
    !cpu.available ? "—" : cpu.usagePct === null ? "measuring…" : `${cpu.usagePct.toFixed(0)}%`;

  const cpuSub = cpu.available
    ? cpu.usagePct === null
      ? "the first reading lands within 5 s"
      : `load ${cpu.load1 === null ? "—" : cpu.load1.toFixed(2)} · ${host.cores} cores`
    : "no /proc/stat on this host";

  const storageSlices = storage.breakdown.map((slice, index) => ({
    label: slice.label,
    value: slice.bytes,
    color: [
      "var(--color-accent)",
      "var(--color-accent-2)",
      "var(--color-accent-3)",
      "var(--color-success)",
      "var(--color-ink-faint)"
    ][index % 5]
  }));

  const breakdownAge =
    storage.breakdownAt === null
      ? "not measured yet"
      : `measured ${Math.round((Date.now() - storage.breakdownAt) / 1000)}s ago`;

  const historyPoints = history?.points ?? [];

  /**
   * ⚠️ Adaptive, and it has to be. On the 24-hour axis hour-only labels read best —
   * "10:00, 14:00, 18:00" — but a young install has only a few minutes of data in
   * that window, and then every label collapses to the *same* hour and the axis
   * reads like a rendering bug. Fall back to minutes until the data really spans
   * more than a few hours.
   */
  const historySpanHours =
    historyPoints.length > 1
      ? (historyPoints[historyPoints.length - 1].t - historyPoints[0].t) / 3600
      : 0;
  const xFormat = range === "24h" && historySpanHours > 6 ? hourLabel : timeLabel;

  return (
    <div className="space-y-5">
      {/* ---------------------------------------------------------- heading */}
      <Glass className="p-6">
        <div className="flex flex-wrap items-start gap-4">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-accent/15 text-accent">
            <Server className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl">Server status</h1>
            <p className="mt-1 text-[13px] text-ink-dim">
              {host.model ?? host.cpuModel} · {host.cores} cores · {host.arch} · up{" "}
              {formatUptime(snapshot.uptimeSec) ?? "—"}
            </p>
            {/*
              ⚠️ The page must say which machine these numbers describe. Docker
              does not namespace /proc, so inside a container they are the host's —
              on the Pi that is the Pi, on Docker Desktop it is Docker's Linux VM.
            */}
            <p className="mt-2 font-mono text-[10px] leading-relaxed text-ink-faint">
              {host.containerized
                ? "Reading the host through /proc from inside a container. On the Pi these are the Pi's own resources; under Docker Desktop they describe Docker's Linux VM."
                : "Reading this machine directly through /proc."}
              {" "}Host memory: {formatBytes(memory.totalBytes)}.
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="flex items-center justify-end gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
              <span className={`h-1.5 w-1.5 rounded-full ${collector.lastSampleAgeMs >= 0 && collector.lastSampleAgeMs < 15000 ? "live-dot bg-success" : "bg-ink-faint"}`} />
              live · {collector.intervalSec}s
            </p>
            <p className="mt-1 font-mono text-[10px] text-ink-faint">
              {collector.samples} sample{collector.samples === 1 ? "" : "s"} ·{" "}
              {collector.retentionHours}h history
            </p>
          </div>
        </div>
      </Glass>

      {/* ------------------------------------------------------------ tiles */}
      <div className="grid gap-4 @sm:grid-cols-2 @2xl:grid-cols-4">
        <Tile
          icon={<Cpu className="h-4 w-4" />}
          label="CPU"
          value={cpuReading}
          sub={cpuSub}
          tone="accent"
          wide={cpu.usagePct === null}
          meter={cpu.available && cpu.usagePct !== null ? { pct: cpu.usagePct, color: "var(--color-accent)" } : null}
        />
        <Tile
          icon={<MemoryStick className="h-4 w-4" />}
          label="Memory"
          value={memory.available ? `${memory.usedPct.toFixed(0)}%` : "—"}
          sub={
            memory.available
              ? `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes)}`
              : "no /proc/meminfo on this host"
          }
          meter={memory.available ? { pct: memory.usedPct, color: "var(--color-accent-2)" } : null}
        />
        <Tile
          icon={<HardDrive className="h-4 w-4" />}
          label="Storage"
          value={storage.available ? `${storage.usedPct.toFixed(0)}%` : "—"}
          sub={storage.available ? `${formatBytes(storage.freeBytes)} free of ${formatBytes(storage.totalBytes)}` : "unavailable"}
          meter={storage.available ? { pct: storage.usedPct, color: "var(--color-accent-3)" } : null}
        />
        <Tile
          icon={<Thermometer className="h-4 w-4" />}
          label="CPU temperature"
          value={thermal.available && thermal.tempC !== null ? `${thermal.tempC.toFixed(0)}°C` : "—"}
          sub={thermal.available ? "SoC, from the thermal zone" : "no sensor on this host"}
          wide={!thermal.available}
          meter={null}
        />
      </div>

      {/* ------------------------------------------------------------- trend */}
      <Glass className="p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-display text-lg">CPU and memory</h2>
          <p className="text-[12px] text-ink-faint">
            {range === "live"
              ? "the last ten minutes, a reading every five seconds — not stored"
              : range === "1h"
                ? "the last hour, one-minute samples"
                : "the last 24 hours, five-minute averages"}
          </p>
          <div className="ml-auto flex gap-1 rounded-full bg-fill p-1">
            {WINDOW_LABELS.map((entry) => (
              <button
                key={entry.key}
                onClick={() => setRange(entry.key)}
                className={`rounded-full px-3 py-1 text-[11px] transition ${
                  range === entry.key ? "bg-accent/20 text-accent" : "text-ink-dim hover:text-ink"
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>

        {historyError ? (
          <p className="mt-4 text-[13px] text-danger">{historyError}</p>
        ) : history === null ? (
          <BlockSkeleton className="mt-4 h-[228px]" />
        ) : (
          <>
            <div className="mt-4">
              <LineChart
                key={range}
                times={historyPoints.map((p) => p.t)}
                series={[
                  {
                    key: "cpu",
                    label: "CPU",
                    color: "var(--color-accent)",
                    values: historyPoints.map((p) => p.cpuPct)
                  },
                  {
                    key: "mem",
                    label: "Memory",
                    color: "var(--color-accent-2)",
                    values: historyPoints.map((p) => p.memPct)
                  }
                ]}
                yMax={100}
                yFormat={(v) => `${v.toFixed(0)}%`}
                valueFormat={(v) => `${v.toFixed(1)}%`}
                xFormat={xFormat}
                emptyMessage={
                  historyPoints.length === 0
                    ? "No history yet — the first sample lands within a minute of the server starting."
                    : "Every reading in this window is unavailable on this host."
                }
              />
            </div>

            <div className="mt-5 grid grid-cols-2 gap-4 @sm:grid-cols-3 @3xl:grid-cols-6">
              <Stat label="CPU avg" value={history.summary.cpu.avg === null ? "—" : `${history.summary.cpu.avg.toFixed(1)}%`} />
              <Stat label="CPU peak" value={history.summary.cpu.max === null ? "—" : `${history.summary.cpu.max.toFixed(1)}%`} />
              <Stat label="CPU p95" value={history.summary.cpu.p95 === null ? "—" : `${history.summary.cpu.p95.toFixed(1)}%`} />
              <Stat label="RAM avg" value={history.summary.mem.avg === null ? "—" : `${history.summary.mem.avg.toFixed(1)}%`} />
              <Stat label="RAM peak" value={history.summary.mem.max === null ? "—" : `${history.summary.mem.max.toFixed(1)}%`} />
              <Stat
                label="Temp peak"
                value={
                  history.summary.tempC.available && history.summary.tempC.max !== null
                    ? `${history.summary.tempC.max.toFixed(0)}°C`
                    : "—"
                }
              />
            </div>

            {/*
              ⚠️ A restart leaves a hole. Saying so is the point: a chart that drew
              a continuous line across it would assert readings never taken.
            */}
            {history.summary.coverage < 0.999 && history.points.length > 0 && (
              <p className="mt-3 font-mono text-[10px] text-ink-faint">
                History covers{" "}
                {/* Below 10% a whole-number percentage rounds a real window to "0%",
                    which reads as "no data" when in fact there is some. */}
                {(history.summary.coverage * 100).toFixed(history.summary.coverage < 0.1 ? 1 : 0)}% of
                this window — the rest was collected while the server was restarting, and the line
                breaks across it.
              </p>
            )}
          </>
        )}
      </Glass>

      {/* --------------------------------------------------- storage volumes */}
      {/*
        ⚠️ One reading is no longer the whole truth. The media moved to the NVMe
        and the catalogue stayed on the SD card, so these are two different disks
        with different sizes and different ways of failing. A page showing only
        the media disk cannot say the card is filling up; a page showing only the
        card under-reports the room for films sixteen-fold.

        ⚠️ `?? []` is not defensive noise: a browser holding an older bundle can
        meet a newer server, and a missing list must render as nothing rather than
        throw and blank the page.
      */}
      {(storage.volumes ?? []).length > 0 && (
        <Glass className="p-6">
          <h2 className="font-display text-lg">Storage volumes</h2>
          <p className="mt-1 text-[12px] text-ink-faint">
            Every disk the server writes to, measured where the bytes actually land.
          </p>

          <div className="mt-5 grid gap-4 @2xl:grid-cols-2">
            {(storage.volumes ?? []).map((volume) => (
              <div key={volume.key} className="rounded-[16px] border border-stroke p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <p className="text-[13px] font-medium text-ink">{volume.label}</p>
                  <p className="font-mono text-[10px] text-ink-faint">{volume.mount}</p>
                </div>

                {volume.available ? (
                  <>
                    <p className="mt-3 font-display text-2xl tabular-nums text-ink">
                      {formatBytes(volume.totalBytes)}
                    </p>
                    <p className="mt-1 text-[12px] text-ink-dim">
                      {formatBytes(volume.usedBytes)} used · {formatBytes(volume.freeBytes)} free
                    </p>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--stroke)]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, volume.usedPct))}%`,
                          background: "var(--color-accent-3)"
                        }}
                      />
                    </div>
                    <p className="mt-1.5 font-mono text-[10px] text-ink-faint">
                      {volume.usedPct.toFixed(1)}% used
                    </p>
                  </>
                ) : (
                  /* ⚠️ Never `0`. "Could not be read" and "empty" are different
                     facts, and only one of them is good news. */
                  <p className="mt-3 text-[12px] text-ink-faint">
                    Not measurable on this host.
                  </p>
                )}
              </div>
            ))}
          </div>
        </Glass>
      )}

      {/* ------------------------------------------------- storage / bars / temp */}
      <div className="grid gap-5 @4xl:grid-cols-3">
        <Glass className="p-6">
          <h2 className="font-display text-lg">Storage</h2>
          <p className="mt-1 text-[12px] text-ink-faint">
            {storage.available ? storage.mount : "unavailable"} · {breakdownAge}
          </p>

          {storage.available ? (
            <>
              <div className="mt-5">
                <Donut
                  slices={storageSlices}
                  centerValue={`${storage.usedPct.toFixed(0)}%`}
                  centerLabel="used"
                />
              </div>
              <p className="mt-4 text-[12px] text-ink-dim">
                {formatBytes(storage.usedBytes)} of {formatBytes(storage.totalBytes)} used ·{" "}
                {formatBytes(storage.freeBytes)} free
              </p>
              {/*
                ⚠️ This pie describes ONE filesystem — the media disk. Every slice
                is measured there, and "Other" is what is left on that same disk.
                ⚠️ It is no longer the SD card's root, so "Other" is no longer the
                OS and Docker; those live on the System volume above.
              */}
              <p className="mt-1 font-mono text-[10px] leading-relaxed text-ink-faint">
                Films, songs and books are counted from the database; artwork by walking the cache.
                Everything else on this filesystem — in-progress uploads, the inbox, and anything
                else the media disk holds — is "Other".
              </p>
            </>
          ) : (
            <p className="mt-4 text-[13px] text-ink-faint">
              The media volume could not be measured on this host.
            </p>
          )}
        </Glass>

        <Glass className="p-6">
          <h2 className="font-display text-lg">CPU load by hour</h2>
          <p className="mt-1 text-[12px] text-ink-faint">average of each hour, last 24 hours</p>
          <div className="mt-5">
            <BarChart
              bars={hourly}
              color="var(--color-accent-2)"
              valueFormat={(v) => `${v.toFixed(0)}%`}
              emptyMessage="No hourly history yet."
            />
          </div>
        </Glass>

        <Glass className="p-6">
          <h2 className="font-display text-lg">Temperature</h2>
          <p className="mt-1 text-[12px] text-ink-faint">
            {thermal.available ? "the Pi's own SoC sensor" : "not available here"}
          </p>

          <div className="mt-5 flex justify-center">
            {thermal.available ? (
              <Gauge
                value={thermal.tempC}
                min={0}
                max={100}
                unit="°"
                label="SoC TEMP"
              />
            ) : (
              /*
               * ⚠️ No gauge at all. An empty dial at zero would read as "the SoC is
               * at freezing point"; the truth is that this host exposes no sensor.
               * Verified absent on a Docker Desktop host.
               */
              <div className="w-full rounded-[16px] border border-stroke p-5 text-center">
                <Thermometer className="mx-auto h-6 w-6 text-ink-faint" />
                <p className="mt-3 text-[13px] text-ink-dim">No thermal sensor on this host</p>
                <p className="mt-2 font-mono text-[10px] leading-relaxed text-ink-faint">
                  {thermal.source} is absent. On the Raspberry Pi this reads the SoC — this machine
                  has no such file, so the reading is reported as unavailable rather than as 0°C.
                </p>
              </div>
            )}
          </div>
        </Glass>
      </div>

      {/* ------------------------------------------------- cores / live / host */}
      <div className="grid gap-5 @4xl:grid-cols-3">
        <Glass className="p-6">
          <h2 className="flex items-center gap-2 font-display text-lg">
            <Layers className="h-4 w-4 text-ink-faint" />
            Cores
          </h2>
          <p className="mt-1 text-[12px] text-ink-faint">
            one bar per core, so a single busy core is distinguishable from four half-busy ones
          </p>

          <div className="mt-5 grid grid-cols-4 gap-3 @sm:grid-cols-6 @2xl:grid-cols-4">
            {cpu.perCore.map((value, index) => (
              <div key={index} className="text-center">
                <div className="mx-auto flex h-24 w-full max-w-[42px] items-end overflow-hidden rounded-[10px] bg-track">
                  {value !== null && (
                    <div
                      className="w-full rounded-[10px] bg-gradient-to-t from-accent to-accent-2 transition-all duration-500"
                      style={{ height: `${Math.min(100, Math.max(2, value))}%` }}
                    />
                  )}
                </div>
                <p className="mt-2 font-mono text-[10px] text-ink-faint">
                  {value === null ? "—" : `${value.toFixed(0)}%`}
                </p>
              </div>
            ))}
          </div>

          <div className="mt-4 flex items-center justify-between font-mono text-[10px] text-ink-faint">
            <span>load {cpu.load1 === null ? "—" : cpu.load1.toFixed(2)} (1m)</span>
            <span>
              {cpu.load5 === null ? "—" : cpu.load5.toFixed(2)} (5m) ·{" "}
              {cpu.load15 === null ? "—" : cpu.load15.toFixed(2)} (15m)
            </span>
          </div>
        </Glass>

        <Glass className="p-6">
          <h2 className="flex items-center gap-2 font-display text-lg">
            <Activity className="h-4 w-4 text-ink-faint" />
            Live, last 10 minutes
          </h2>
          <p className="mt-1 text-[12px] text-ink-faint">
            five-second readings · kept in memory, not written to disk
          </p>

          <div className="mt-5 space-y-5">
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-[12px] text-ink-dim">CPU</span>
                <span className="font-mono text-[15px] text-accent">{cpuReading}</span>
              </div>
              <div className="mt-2">
                <Sparkline values={liveSeries.map((r) => r.cpuPct)} color="var(--color-accent)" />
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-[12px] text-ink-dim">Memory</span>
                <span className="font-mono text-[15px] text-accent-2">
                  {memory.available ? `${memory.usedPct.toFixed(0)}%` : "—"}
                </span>
              </div>
              <div className="mt-2">
                <Sparkline values={liveSeries.map((r) => r.memPct)} color="var(--color-accent-2)" />
              </div>
            </div>
          </div>

          {liveSeries.length < 3 && (
            <p className="mt-3 font-mono text-[10px] text-ink-faint">
              Filling — {liveSeries.length} of {LIVE_POINTS} points collected since this page opened.
            </p>
          )}
        </Glass>

        <Glass className="p-6">
          <h2 className="flex items-center gap-2 font-display text-lg">
            <Radio className="h-4 w-4 text-ink-faint" />
            This machine
          </h2>

          <div className="mt-4">
            {/*
              ⚠️ Docker gives every container its own UTS namespace, so this is the
              CONTAINER's hostname — its id — and not the Pi's, on the Pi as much as
              here. It is labelled for what it is rather than printed under a heading
              that says "this machine"; the board model is the reliable answer to
              "is this the Pi".
            */}
            <Row
              label={host.containerized ? "Container hostname" : "Hostname"}
              value={host.hostname}
            />
            <Row label="Board" value={host.model ?? "not a Raspberry Pi (no device tree model)"} />
            <Row label="Processor" value={host.cpuModel} />
            <Row label="Cores" value={String(host.cores)} />
            <Row label="Platform" value={`${host.platform} · ${host.arch}`} />
            <Row label="Uptime" value={formatUptime(snapshot.uptimeSec) ?? "—"} />
            <Row
              label="This container"
              value={
                container.available && container.memUsedBytes !== null
                  ? `${formatBytes(container.memUsedBytes)}${container.memLimitBytes ? ` of ${formatBytes(container.memLimitBytes)}` : ""}`
                  : "not reported by this host"
              }
            />
            <Row label="Server process up" value={formatUptime(snapshot.processUptimeSec) ?? "—"} />
            <Row
              label="Last reading"
              value={
                collector.lastSampleAgeMs < 0
                  ? "waiting for the first tick"
                  : `${Math.round(collector.lastSampleAgeMs / 1000)}s ago`
              }
            />
            <Row
              label="History held"
              value={`${collector.samples} minutes of ${collector.retentionHours}h`}
            />
          </div>

          {memory.swapTotalBytes > 0 ? (
            <p className="mt-3 flex items-center gap-2 font-mono text-[10px] text-ink-faint">
              <RefreshCw className="h-3 w-3" />
              swap {formatBytes(memory.swapUsedBytes)} of {formatBytes(memory.swapTotalBytes)} used
            </p>
          ) : (
            <p className="mt-3 flex items-center gap-2 font-mono text-[10px] text-ink-faint">
              <Clock className="h-3 w-3" />
              swap: none configured — not a fault, and not drawn as 0%
            </p>
          )}
        </Glass>
      </div>
    </div>
  );
}
