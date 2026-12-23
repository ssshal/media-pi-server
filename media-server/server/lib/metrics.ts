import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyReply } from "fastify";

import { db } from "../db";
import { config } from "../config";

/**
 * Resource readings for the admin Server status page (round 11).
 *
 * Everything the panel knows about the machine it runs on is read here, in one
 * place, so no other module opens `/proc`.
 *
 * Three rules govern this file, and each of them exists because the opposite is
 * a believable lie rather than an obvious bug:
 *
 *   1. **A reading that cannot be taken is `null`, never `0`.** `0 °C` is a claim
 *      about a frozen Pi and `0%` about an idle one. Neither is "unknown", and a
 *      chart carries a wrong number for as long as it remembers it.
 *   2. **A counter is not a measurement.** `/proc/stat` holds jiffies since boot;
 *      a percentage only exists as the difference between two reads.
 *   3. **The numbers describe the host, and on a development machine the host is
 *      not the computer you are sitting at.** Docker does not namespace
 *      `/proc/stat` or `/proc/meminfo`, so inside the container these are the
 *      host's values — on the Pi, the Pi's, which is the point of the page. On
 *      Docker Desktop they describe Docker's Linux VM. `host` travels with every
 *      payload so the page can say which.
 *
 * See the project vault, `architecture/05-server-metrics.md`.
 */

// --------------------------------------------------------------------- shape

/** Jiffies since boot. Meaningless on its own — see `usageSince()`. */
type Jiffies = { total: number; idle: number };

type CpuCounters = { overall: Jiffies; cores: Jiffies[] };

/**
 * One five-second reading. This is what the live ring holds, and what the
 * minute roll-up averages — the same shape serves both so there is one
 * definition of a "sample" rather than two that can drift.
 */
export type MetricsSample = {
  t: number;
  cpuPct: number | null;
  memUsedBytes: number;
  memTotalBytes: number;
  swapUsedBytes: number;
  load1: number;
  tempC: number | null;
  diskUsedBytes: number;
  diskTotalBytes: number;
};

export type StorageSlice = { label: string; bytes: number };

/**
 * One filesystem, as the Server status page reports it.
 *
 * ⚠️ A volume that cannot be read is `available: false` with **no invented
 * numbers** — never `0`, which reads as "empty, and fine".
 */
export type StorageVolume = {
  key: "media" | "system";
  label: string;
  mount: string;
  available: boolean;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
};

export type MetricsSnapshot = {
  now: number;
  host: {
    hostname: string;
    platform: string;
    arch: string;
    cores: number;
    cpuModel: string;
    /** From /proc/device-tree/model — present on a Pi and nowhere else. */
    model: string | null;
    containerized: boolean;
    memorySource: "host";
  };
  cpu: {
    available: boolean;
    usagePct: number | null;
    perCore: (number | null)[];
    load1: number | null;
    load5: number | null;
    load15: number | null;
  };
  memory: {
    available: boolean;
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usedPct: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  };
  storage: {
    available: boolean;
    mount: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPct: number;
    /**
     * Every filesystem worth naming — the media library first.
     *
     * ⚠️ The fields above still describe **the media volume**, so the donut, the
     * stat tile and the `diskUsedBytes`/`diskTotalBytes` history rows are
     * unaffected by the arrival of a second disk.
     */
    volumes: StorageVolume[];
    breakdown: StorageSlice[];
    breakdownAt: number | null;
  };
  thermal: {
    available: boolean;
    tempC: number | null;
    source: string;
  };
  container: {
    available: boolean;
    memUsedBytes: number | null;
    memLimitBytes: number | null;
  };
  uptimeSec: number | null;
  processUptimeSec: number;
};

export type MetricsHistoryPoint = {
  t: number;
  cpuPct: number | null;
  memPct: number | null;
  memUsedBytes: number | null;
  tempC: number | null;
  diskUsedPct: number | null;
  load1: number | null;
};

export type MetricsHistory = {
  window: WindowKey;
  bucketSec: number;
  from: number;
  to: number;
  points: MetricsHistoryPoint[];
  summary: {
    cpu: { avg: number | null; max: number | null; p95: number | null };
    mem: { avg: number | null; max: number | null; p95: number | null };
    tempC: { available: boolean; max: number | null };
    /** Fraction of expected buckets that actually exist. A restart leaves a hole. */
    coverage: number;
  };
};

// ------------------------------------------------------------------ cadence

const SAMPLE_INTERVAL_MS = 5_000;
/** Ten minutes at five-second resolution — the same span the client keeps. */
const LIVE_POINTS = 120;
const RETENTION_HOURS = 24;
/**
 * 25 hours rather than 24 so a request for "the last 24 hours" is never
 * short-changed by the prune that just ran. The table settles around 1500 rows.
 */
const RETENTION_SEC = (RETENTION_HOURS + 1) * 3600;

/** The one directory walk in this file, and it is bounded in time as well as depth. */
const CACHE_WALK_BUDGET_MS = 1_500;

const THERMAL_PATH = "/sys/class/thermal/thermal_zone0/temp";
/** Present on a Raspberry Pi, absent everywhere else. */
const DEVICE_MODEL_PATH = "/proc/device-tree/model";

// ------------------------------------------------------------------- readings

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    // Absent, or not readable from inside this container. Not an error to log —
    // "this host does not expose it" is a normal answer, and the caller turns it
    // into `available: false` rather than a zero.
    return null;
  }
}

/**
 * `/proc/stat`, as raw jiffies.
 *
 * `iowait` counts as **idle**, not busy: a thread waiting on the disk is not
 * using the CPU, and counting it as work would blame the processor for a slow
 * card. This matters on a Pi, where the library may be on an SD card.
 */
async function readCpuCounters(): Promise<CpuCounters | null> {
  const text = await readText("/proc/stat");
  if (text === null) return null;

  let overall: Jiffies | null = null;
  const cores: Jiffies[] = [];

  for (const line of text.split("\n")) {
    if (!line.startsWith("cpu")) continue;
    const parts = line.trim().split(/\s+/);
    const label = parts[0];
    const values = parts.slice(1).map(Number);
    if (values.length < 4 || values.some((v) => !Number.isFinite(v))) continue;

    const user = values[0];
    const nice = values[1];
    const system = values[2];
    const idle = values[3];
    const iowait = values[4] ?? 0;
    const irq = values[5] ?? 0;
    const softirq = values[6] ?? 0;
    const steal = values[7] ?? 0;

    const total = user + nice + system + idle + iowait + irq + softirq + steal;
    const counters = { total, idle: idle + iowait };
    if (label === "cpu") overall = counters;
    else cores.push(counters);
  }

  return overall ? { overall, cores } : null;
}

/**
 * The percentage between two reads — and `null` when there is no elapsed time
 * to divide by.
 *
 * ⚠️ The first tick after start has no predecessor, so its answer is `null`, not
 * `0%`. Zero means "the CPU is completely idle", which is a different claim, and
 * on a page that keeps ten minutes of live history it would be a lie the chart
 * carried until the point scrolled off.
 */
function usageSince(previous: Jiffies, current: Jiffies): number | null {
  const totalDelta = current.total - previous.total;
  if (totalDelta <= 0) return null;
  const idleDelta = current.idle - previous.idle;
  return clampPct(((totalDelta - idleDelta) / totalDelta) * 100);
}

type MemoryReading = {
  totalBytes: number;
  availableBytes: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
};

/**
 * `/proc/meminfo`.
 *
 * ⚠️ `MemAvailable`, never `MemFree`. Linux spends free RAM on page cache, so
 * `MemFree` on a healthy idle machine reads alarmingly low and a dashboard built
 * on it reports a panic that is not happening. When `MemAvailable` is absent —
 * a pre-3.14 kernel, which is not a case any supported Pi hits — this returns
 * `null` rather than quietly falling back to the wrong field.
 */
async function readMemory(): Promise<MemoryReading | null> {
  const text = await readText("/proc/meminfo");
  if (text === null) return null;

  const values = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match = /^([A-Za-z_()0-9]+):\s+(\d+)\s*kB$/.exec(line.trim());
    if (match) values.set(match[1], Number(match[2]) * 1024);
  }

  const totalBytes = values.get("MemTotal");
  const availableBytes = values.get("MemAvailable");
  if (totalBytes === undefined || availableBytes === undefined || totalBytes <= 0) return null;

  const swapTotalBytes = values.get("SwapTotal") ?? 0;
  const swapFreeBytes = values.get("SwapFree") ?? 0;

  return {
    totalBytes,
    availableBytes: Math.min(availableBytes, totalBytes),
    swapTotalBytes,
    swapUsedBytes: Math.max(0, swapTotalBytes - swapFreeBytes)
  };
}

async function readLoad(): Promise<{ load1: number; load5: number; load15: number } | null> {
  const text = await readText("/proc/loadavg");
  if (text === null) return null;

  // ⚠️ Validate the first three fields ONLY. A loadavg line is
  // "0.07 0.20 0.09 1/295 83" — the last two are a runnable/total process count
  // and the highest pid, neither of which is a number as written. Checking every
  // field parsed as a number rejected the whole line over "1/295" and reported a
  // perfectly healthy host as having no load average at all. Found by running it.
  const parts = text.trim().split(/\s+/);
  if (parts.length < 3) return null;
  const [load1, load5, load15] = parts.slice(0, 3).map(Number);
  if (![load1, load5, load15].every(Number.isFinite)) return null;
  return { load1, load5, load15 };
}

/** Host uptime in seconds. The first field of `/proc/uptime`. */
async function readUptime(): Promise<number | null> {
  const text = await readText("/proc/uptime");
  if (text === null) return null;
  const value = Number(text.trim().split(/\s+/)[0]);
  return Number.isFinite(value) ? value : null;
}

/**
 * The SoC temperature, or `null`.
 *
 * ⚠️ **Verified absent on a Docker Desktop host**: `/sys/class/thermal/` there
 * contains only `cooling_device0…7` and no `thermal_zone0/temp` at all. So this
 * is not a theoretical edge case — it is the normal case on every development
 * machine here, and the page renders an explanation instead of a gauge.
 */
async function readThermal(): Promise<number | null> {
  const text = await readText(THERMAL_PATH);
  if (text === null) return null;
  const milliDegrees = Number(text.trim());
  if (!Number.isFinite(milliDegrees) || milliDegrees <= 0) return null;
  return Math.round((milliDegrees / 1000) * 10) / 10;
}

/**
 * The board's own name, from the device tree.
 *
 * Read rather than configured on purpose: there is no `IS_PI` flag to fall out of
 * step with the hardware it is describing. The file is NUL-terminated.
 */
async function readDeviceModel(): Promise<string | null> {
  const text = await readText(DEVICE_MODEL_PATH);
  if (text === null) return null;
  const model = text.replace(/\0/g, "").trim();
  return model === "" ? null : model;
}

/** This container's own footprint, from cgroup v2, then v1. Null where neither exists. */
async function readContainerMemory(): Promise<{ used: number | null; limit: number | null }> {
  const readNumber = async (file: string): Promise<number | null> => {
    const text = await readText(file);
    if (text === null) return null;
    const value = Number(text.trim());
    // cgroup v2 writes "max" rather than a number when nothing is limited.
    return Number.isFinite(value) && value > 0 ? value : null;
  };

  const used =
    (await readNumber("/sys/fs/cgroup/memory.current")) ??
    (await readNumber("/sys/fs/cgroup/memory/memory.usage_in_bytes"));
  const limit =
    (await readNumber("/sys/fs/cgroup/memory.max")) ??
    (await readNumber("/sys/fs/cgroup/memory/memory.limit_in_bytes"));

  return { used, limit };
}

/**
 * Total bytes under a directory, abandoned after a deadline.
 *
 * ⚠️ This is the only expensive reading in the file, and it is why it runs **once
 * a minute at most** and never on a request path. The deadline is a real safety
 * net rather than a formality: a cache with tens of thousands of posters on a Pi
 * would otherwise stall the event loop that is also serving video.
 */
async function directoryBytes(root: string): Promise<number> {
  const deadline = Date.now() + CACHE_WALK_BUDGET_MS;
  let total = 0;
  const stack: string[] = [root];

  while (stack.length > 0) {
    if (Date.now() > deadline) break;
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += (await fsp.stat(full)).size;
        } catch {
          /* vanished between readdir and stat — not worth reporting */
        }
      }
    }
  }

  return total;
}

// ------------------------------------------------------------------- storage

type StorageReading = {
  available: boolean;
  /** `stat.dev` — the identity used to tell whether two paths are one disk. */
  dev: number;
  mount: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
};

/**
 * One filesystem, measured at `root`.
 *
 * ⚠️ `bavail`, not `bfree`. `bavail` is what an unprivileged process may actually
 * write into, and it is **the same field the upload free-space reserve check in
 * `routes/admin.ts` already uses** — so the Dashboard's ring and this page's donut
 * cannot disagree about what "free" means.
 */
async function readVolume(root: string): Promise<StorageReading | null> {
  try {
    // ⚠️ Two calls, deliberately. `statfs` gives the sizes but carries no device
    // id — `StatsFs` has no `dev` — and the device is what tells us whether two
    // paths are the same disk. `stat` supplies it.
    const [stat, stats] = await Promise.all([fsp.statfs(root), fsp.stat(root)]);
    const totalBytes = stat.blocks * stat.bsize;
    const freeBytes = stat.bavail * stat.bsize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
      available: true,
      dev: Number(stats.dev),
      mount: root,
      totalBytes,
      freeBytes,
      usedBytes,
      usedPct: clampPct((usedBytes / totalBytes) * 100)
    };
  } catch {
    return null;
  }
}

/**
 * The filesystem holding the media volume.
 *
 * ⚠️ **This is the NVMe now, not the SD card.** It used to report the card's root
 * filesystem, because on the Pi everything the app touched lived on one disk.
 * Since the media moved to the NVMe it reports the drive that actually holds the
 * films — which is what "how much room is left for films?" is asking.
 */
async function readStorage(): Promise<StorageReading | null> {
  return readVolume(config.mediaRoot);
}

function toVolume(
  key: StorageVolume["key"],
  label: string,
  reading: StorageReading | null,
  mount: string
): StorageVolume {
  if (!reading) {
    // ⚠️ No invented numbers: a volume that cannot be read says exactly that.
    return {
      key,
      label,
      mount,
      available: false,
      totalBytes: 0,
      freeBytes: 0,
      usedBytes: 0,
      usedPct: 0
    };
  }
  return {
    key,
    label,
    mount,
    available: true,
    totalBytes: reading.totalBytes,
    freeBytes: reading.freeBytes,
    usedBytes: reading.usedBytes,
    usedPct: reading.usedPct
  };
}

/**
 * Every filesystem worth naming: the media library first, then the system disk.
 *
 * ⚠️ **De-duplicated by `stat.dev`.** Where both paths resolve to the same disk —
 * this Mac, or a Pi before the NVMe — the page shows **one** volume. One disk
 * wearing two names is worse than one name.
 */
async function readVolumes(media: StorageReading | null): Promise<StorageVolume[]> {
  const volumes = [toVolume("media", "Media library", media, config.mediaRoot)];
  const system = await readVolume(config.systemRoot);
  if (system && (media === null || system.dev !== media.dev)) {
    volumes.push(toVolume("system", "System", system, config.systemRoot));
  }
  return volumes;
}

/** True when `root` is on the filesystem identified by `dev`. */
async function isOnDevice(root: string, dev: number): Promise<boolean> {
  try {
    // ⚠️ `stat`, not `statfs`: the device id lives on `Stats`, not `StatsFs`.
    return Number((await fsp.stat(root)).dev) === dev;
  } catch {
    return false;
  }
}

/**
 * What is using the media volume, as the pie the owner asked for.
 *
 * ⚠️ **Every slice must be measured on the same filesystem as `storage.usedBytes`.**
 * `Other` is `usedBytes − known`, so one slice read from a different disk makes the
 * remainder wrong by exactly that slice's size — silently, with the pie still
 * looking perfectly plausible.
 *
 * That is not hypothetical. The artwork cache used to live on the SD card while
 * `usedBytes` described the media disk; it now lives on the media volume with
 * everything else, and the `dev` check in the body means it is **dropped from the
 * pie** rather than mis-subtracted if a future layout separates them again.
 *
 * ⚠️ **"Other" is a real slice, not a rounding error** — it is the uploads area,
 * the inbox, and whatever else the media disk happens to hold.
 */
async function readBreakdown(storage: StorageReading): Promise<StorageSlice[]> {
  const sum = (table: string): number => {
    try {
      const row = db.prepare(`SELECT COALESCE(SUM(file_bytes), 0) AS bytes FROM ${table}`).get() as
        | { bytes: number }
        | undefined;
      return row?.bytes ?? 0;
    } catch {
      return 0;
    }
  };

  const films = sum("movies");
  const songs = sum("tracks");
  const books = sum("books");

  // ⚠️ Only subtract artwork when it sits on the very disk this pie describes.
  const artworkBytes = await directoryBytes(config.assetsRoot);
  const artworkOnThisVolume = await isOnDevice(config.assetsRoot, storage.dev);

  const known = films + songs + books + (artworkOnThisVolume ? artworkBytes : 0);
  const other = Math.max(0, storage.usedBytes - known);

  const slices: StorageSlice[] = [
    { label: "Films", bytes: films },
    { label: "Songs", bytes: songs },
    { label: "Books", bytes: books }
  ];
  // ⚠️ Omitted rather than folded into "Other": a number measured on a different
  // filesystem cannot be subtracted from this one's usage.
  if (artworkOnThisVolume) slices.push({ label: "Artwork", bytes: artworkBytes });
  slices.push({ label: "Other", bytes: other });
  return slices;
}

// -------------------------------------------------------------------- state

let previousCpu: CpuCounters | null = null;
let snapshot: MetricsSnapshot | null = null;
let storageBreakdown: StorageSlice[] = [];
let storageBreakdownAt: number | null = null;
let lastTickAt = 0;
let ticks = 0;
let flushFailures = 0;

/** Ten minutes of five-second readings. Bounded on purpose — see the push below. */
const live: MetricsSample[] = [];
/** The readings belonging to the minute currently being collected. */
let pending: MetricsSample[] = [];
let pendingMinute: number | null = null;

const subscribers = new Set<FastifyReply>();

export function subscribeMetrics(reply: FastifyReply): void {
  subscribers.add(reply);
  reply.raw.on("close", () => subscribers.delete(reply));
}

/** Milliseconds since the last five-second tick — how fresh the page's numbers are. */
export function sampleAgeMs(): number {
  return lastTickAt === 0 ? -1 : Date.now() - lastTickAt;
}

export function currentSnapshot(): MetricsSnapshot | null {
  return snapshot;
}

// ------------------------------------------------------------------ roll-up

function mean(values: (number | null)[]): number | null {
  const numbers = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (numbers.length === 0) return null;
  return numbers.reduce((a, b) => a + b, 0) / numbers.length;
}

/**
 * Write the minute's row, prune, and refresh the storage breakdown.
 *
 * ⚠️ The mean of the whole minute, not the last reading. A one-minute bucket is
 * what the 24-hour chart draws, and a 20-second spike inside it is real usage
 * that a point sample at second 55 would miss entirely.
 *
 * ⚠️ `INSERT OR REPLACE` on a minute primary key: a restart inside a minute
 * overwrites that minute instead of adding a second row. Two rows for one minute
 * would double-weight it in every average the history endpoint computes, and
 * would look exactly like a spike the machine never had.
 */
function flushMinute(minute: number, storage: StorageReading | null): void {
  const samples = pending;
  pending = [];

  const cpuPct = mean(samples.map((s) => s.cpuPct));
  const memUsed = mean(samples.map((s) => s.memUsedBytes));
  const memTotal = mean(samples.map((s) => s.memTotalBytes));

  // No CPU reading at all means every sample in this minute was the first tick
  // after a restart. Writing a row would mean inventing a number for a column
  // that is NOT NULL, so the minute is skipped instead — the next one is real.
  if (cpuPct === null || memUsed === null || memTotal === null || samples.length === 0) return;

  const bucket = minute * 60;
  try {
    db.prepare(
      `INSERT OR REPLACE INTO metrics_samples
         (bucket, cpu_pct, mem_used, mem_total, swap_used, load1, temp_c, disk_used, disk_total, sampled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    ).run(
      bucket,
      cpuPct,
      Math.round(memUsed),
      Math.round(memTotal),
      Math.round(mean(samples.map((s) => s.swapUsedBytes)) ?? 0),
      mean(samples.map((s) => s.load1)) ?? 0,
      mean(samples.map((s) => s.tempC)),
      Math.round(mean(samples.map((s) => s.diskUsedBytes)) ?? 0),
      Math.round(mean(samples.map((s) => s.diskTotalBytes)) ?? 0)
    );

    db.prepare("DELETE FROM metrics_samples WHERE bucket < ?").run(
      Math.floor(Date.now() / 1000) - RETENTION_SEC
    );
  } catch (err) {
    // A status page must never be the reason the server falls over. Report the
    // first failure loudly and then stay quiet rather than spamming the log.
    flushFailures += 1;
    if (flushFailures === 1) {
      console.error("[metrics] could not write a history sample:", err);
    }
    return;
  }

  if (storage) {
    void readBreakdown(storage).then((breakdown) => {
      storageBreakdown = breakdown;
      storageBreakdownAt = Date.now();
    });
  }
}

// -------------------------------------------------------------------- tick

async function tick(): Promise<void> {
  const now = Date.now();
  lastTickAt = now;
  ticks += 1;

  const [cpu, memory, load, uptime, tempC, storage, container] = await Promise.all([
    readCpuCounters(),
    readMemory(),
    readLoad(),
    readUptime(),
    readThermal(),
    readStorage(),
    readContainerMemory()
  ]);

  // Every named filesystem. ⚠️ Derived from the media reading so the two can be
  // de-duplicated — one disk reported under two names is worse than one name.
  const volumes = await readVolumes(storage);

  let cpuPct: number | null = null;
  let perCore: (number | null)[] = [];
  if (cpu) {
    if (previousCpu) {
      cpuPct = usageSince(previousCpu.overall, cpu.overall);
      perCore = cpu.cores.map((core, i) =>
        previousCpu?.cores[i] ? usageSince(previousCpu.cores[i], core) : null
      );
    } else {
      // ⚠️ First tick after start: there is no predecessor, so there is no
      // percentage. `null`, never 0 — the page says "measuring…" for five seconds.
      perCore = cpu.cores.map(() => null);
    }
    previousCpu = cpu;
  }

  const memTotalBytes = memory?.totalBytes ?? 0;
  const memUsedBytes = memory ? Math.max(0, memory.totalBytes - memory.availableBytes) : 0;

  const sample: MetricsSample = {
    t: now,
    cpuPct,
    memUsedBytes,
    memTotalBytes,
    swapUsedBytes: memory?.swapUsedBytes ?? 0,
    load1: load?.load1 ?? 0,
    tempC,
    diskUsedBytes: storage?.usedBytes ?? 0,
    diskTotalBytes: storage?.totalBytes ?? 0
  };

  // Roll the minute over *before* this sample joins `pending`, so a reading taken
  // in the new minute is never averaged into the old one.
  const minute = Math.floor(now / 60_000);
  if (pendingMinute === null) {
    pendingMinute = minute;
    // The very first tick also pays for the storage breakdown, so the page has a
    // pie immediately instead of after a minute of nothing.
    if (storage) {
      void readBreakdown(storage).then((breakdown) => {
        storageBreakdown = breakdown;
        storageBreakdownAt = Date.now();
      });
    }
  } else if (minute !== pendingMinute) {
    flushMinute(pendingMinute, storage);
    pendingMinute = minute;
  }

  pending.push(sample);

  // ⚠️ Bounded on purpose. An unbounded array pushed to every five seconds is a
  // memory leak in a tab left open overnight, and it presents as the dashboard
  // "getting slow" rather than as a bug.
  live.push(sample);
  while (live.length > LIVE_POINTS) live.shift();

  snapshot = {
    now,
    host: {
      // ⚠️ This is the **container's** hostname, not the host's. Docker gives a
      // container its own UTS namespace, so `os.hostname()` returns the container
      // id — on the Pi as much as on a development machine. Reading the host's own
      // name is not possible from inside without `--uts=host`, so the page labels
      // the field for what it is rather than printing "bfee30ec77c0" under a
      // heading that says "this machine". The board model below is the reliable
      // answer to "is this the Pi".
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      cores: os.cpus().length,
      cpuModel: os.cpus()[0]?.model?.trim() ?? "unknown",
      model: await readDeviceModel(),
      containerized: await isContainerized(),
      memorySource: "host"
    },
    cpu: {
      available: cpu !== null,
      usagePct: cpuPct,
      perCore,
      load1: load?.load1 ?? null,
      load5: load?.load5 ?? null,
      load15: load?.load15 ?? null
    },
    memory: {
      available: memory !== null,
      totalBytes: memTotalBytes,
      usedBytes: memUsedBytes,
      availableBytes: memory?.availableBytes ?? 0,
      usedPct: memTotalBytes > 0 ? clampPct((memUsedBytes / memTotalBytes) * 100) : 0,
      swapTotalBytes: memory?.swapTotalBytes ?? 0,
      swapUsedBytes: memory?.swapUsedBytes ?? 0
    },
    storage: {
      available: storage !== null,
      mount: config.mediaRoot,
      totalBytes: storage?.totalBytes ?? 0,
      usedBytes: storage?.usedBytes ?? 0,
      freeBytes: storage?.freeBytes ?? 0,
      usedPct: storage?.usedPct ?? 0,
      volumes,
      breakdown: storageBreakdown,
      breakdownAt: storageBreakdownAt
    },
    thermal: { available: tempC !== null, tempC, source: THERMAL_PATH },
    container: { available: container.limit !== null || container.used !== null, memUsedBytes: container.used, memLimitBytes: container.limit },
    uptimeSec: uptime,
    processUptimeSec: Math.round(process.uptime())
  };

  broadcast();
}

/** Docker drops this file into every container it starts. */
let containerized: boolean | null = null;
async function isContainerized(): Promise<boolean> {
  if (containerized !== null) return containerized;
  try {
    await fsp.access("/.dockerenv");
    containerized = true;
  } catch {
    containerized = false;
  }
  return containerized;
}

function broadcast(): void {
  if (subscribers.size === 0) return;
  const payload = `data: ${JSON.stringify(snapshotPayload())}\n\n`;
  for (const reply of subscribers) {
    try {
      reply.raw.write(payload);
    } catch {
      subscribers.delete(reply);
    }
  }
}

/**
 * Start the collector.
 *
 * ⚠️ Called from `index.ts` **after `migrate()`**, never at import time: this
 * module reaches for `metrics_samples`, and the table is created by the migration.
 */
export function startMetrics(): void {
  void tick();
  const timer = setInterval(() => void tick(), SAMPLE_INTERVAL_MS);
  // Never hold the process open for a status reading.
  timer.unref();
}

export function collectorInfo() {
  let samples = 0;
  let oldest: number | null = null;
  let newest: number | null = null;
  try {
    const row = db
      .prepare("SELECT COUNT(*) AS n, MIN(bucket) AS oldest, MAX(bucket) AS newest FROM metrics_samples")
      .get() as { n: number; oldest: number | null; newest: number | null };
    samples = row.n;
    oldest = row.oldest;
    newest = row.newest;
  } catch {
    /* the table is missing — report zero rather than failing the request */
  }

  return {
    intervalSec: SAMPLE_INTERVAL_MS / 1000,
    lastSampleAgeMs: sampleAgeMs(),
    ticks,
    samples,
    oldestBucket: oldest,
    newestBucket: newest,
    retentionHours: RETENTION_HOURS
  };
}

export function snapshotPayload(): (MetricsSnapshot & { collector: ReturnType<typeof collectorInfo> }) | null {
  if (!snapshot) return null;
  return { ...snapshot, collector: collectorInfo() };
}

// ------------------------------------------------------------------ history

export const WINDOWS = {
  live: { bucketSec: 5, seconds: LIVE_POINTS * 5, source: "memory" as const },
  "1h": { bucketSec: 60, seconds: 3600, source: "db" as const },
  "24h": { bucketSec: 300, seconds: 86_400, source: "db" as const }
};

export type WindowKey = keyof typeof WINDOWS;

export function isWindowKey(value: string): value is WindowKey {
  return Object.prototype.hasOwnProperty.call(WINDOWS, value);
}

/** ⚠️ The cap the endpoint enforces, whatever the window. See the vault, §3.4. */
export const MAX_POINTS = 300;

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function summarise(points: MetricsHistoryPoint[]): MetricsHistory["summary"] {
  const cpu = points.map((p) => p.cpuPct).filter((v): v is number => v !== null);
  const mem = points.map((p) => p.memPct).filter((v): v is number => v !== null);
  const temps = points.map((p) => p.tempC).filter((v): v is number => v !== null);

  return {
    cpu: {
      avg: mean(cpu),
      max: cpu.length > 0 ? Math.max(...cpu) : null,
      p95: percentile(cpu, 0.95)
    },
    mem: {
      avg: mean(mem),
      max: mem.length > 0 ? Math.max(...mem) : null,
      p95: percentile(mem, 0.95)
    },
    tempC: { available: temps.length > 0, max: temps.length > 0 ? Math.max(...temps) : null },
    coverage: 0
  };
}

/**
 * A series for the chart.
 *
 * ⚠️ Bucketed up until it fits `MAX_POINTS`, whatever the window — 1440 points
 * across three series is thousands of SVG nodes and a chart that stutters on a
 * phone, for a trend whose shape does not change between one minute and the next.
 * Doing it here rather than in the component means a future longer window
 * inherits the rule instead of bypassing it.
 *
 * ⚠️ `live` is answered from the in-memory ring and touches no table, because the
 * live series is deliberately not persisted.
 */
export function readHistory(window: WindowKey): MetricsHistory {
  const config_ = WINDOWS[window];
  const nowSec = Math.floor(Date.now() / 1000);

  if (config_.source === "memory") {
    const from = nowSec - config_.seconds;
    const points: MetricsHistoryPoint[] = live
      .filter((s) => s.t >= from * 1000)
      .map((s) => ({
        t: Math.floor(s.t / 1000),
        cpuPct: s.cpuPct,
        memPct: s.memTotalBytes > 0 ? clampPct((s.memUsedBytes / s.memTotalBytes) * 100) : null,
        memUsedBytes: s.memUsedBytes,
        tempC: s.tempC,
        diskUsedPct: s.diskTotalBytes > 0 ? clampPct((s.diskUsedBytes / s.diskTotalBytes) * 100) : null,
        load1: s.load1
      }));

    const expected = Math.max(1, Math.floor(config_.seconds / config_.bucketSec));
    const summary = summarise(points);
    summary.coverage = Math.min(1, points.length / expected);
    return { window, bucketSec: config_.bucketSec, from, to: nowSec, points, summary };
  }

  const to = nowSec;
  const from = to - config_.seconds;

  let rows: {
    t: number;
    cpu: number | null;
    memUsed: number | null;
    memTotal: number | null;
    temp: number | null;
    diskUsed: number | null;
    diskTotal: number | null;
    load1: number | null;
  }[] = [];

  try {
    rows = db
      .prepare(
        `SELECT CAST(bucket / ? AS INTEGER) * ? AS t,
                AVG(cpu_pct)    AS cpu,
                AVG(mem_used)   AS memUsed,
                AVG(mem_total)  AS memTotal,
                AVG(temp_c)     AS temp,
                AVG(disk_used)  AS diskUsed,
                AVG(disk_total) AS diskTotal,
                AVG(load1)      AS load1
           FROM metrics_samples
          WHERE bucket >= ? AND bucket <= ?
          GROUP BY t
          ORDER BY t ASC`
      )
      .all(config_.bucketSec, config_.bucketSec, from, to) as typeof rows;
  } catch {
    /* no history table yet — an empty series is the honest answer */
  }

  const points: MetricsHistoryPoint[] = rows.map((row) => ({
    t: row.t,
    cpuPct: row.cpu,
    memPct: row.memTotal && row.memTotal > 0 && row.memUsed !== null
      ? clampPct((row.memUsed / row.memTotal) * 100)
      : null,
    memUsedBytes: row.memUsed === null ? null : Math.round(row.memUsed),
    tempC: row.temp,
    diskUsedPct: row.diskTotal && row.diskTotal > 0 && row.diskUsed !== null
      ? clampPct((row.diskUsed / row.diskTotal) * 100)
      : null,
    load1: row.load1
  }));

  const expected = Math.max(1, Math.floor(config_.seconds / config_.bucketSec));
  const summary = summarise(points);
  // ⚠️ A restart leaves a hole. Report how much of the window is real rather than
  // drawing a straight segment across readings that were never taken.
  summary.coverage = Math.min(1, points.length / expected);

  return { window, bucketSec: config_.bucketSec, from, to, points, summary };
}
