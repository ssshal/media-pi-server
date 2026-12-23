/**
 * Launching Chrome and driving one page.
 *
 * The browser is launched with `--remote-debugging-port=0` and the real port is
 * read back from the profile's `DevToolsActivePort` file. That avoids the
 * classic "port already in use" flake when two runs overlap or a previous Chrome
 * is still shutting down.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CDP } from "./cdp.mjs";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium"
].filter(Boolean);

export function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* try the next one */
    }
  }
  throw new Error(
    "No Chrome/Chromium binary found. Set CHROME_PATH to the executable, e.g.\n" +
      '  CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"'
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForFile(file, { timeoutMs = 20_000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8").trim();
      if (text) return text;
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${file}`);
}

/** A thin, promise-based handle on one attached page target. */
export class Page {
  #conn;
  #sessionId;

  constructor(conn, sessionId) {
    this.#conn = conn;
    this.#sessionId = sessionId;
  }

  get sessionId() {
    return this.#sessionId;
  }

  send(method, params = {}, opts) {
    return this.#conn.send(method, params, this.#sessionId, opts);
  }

  /** Evaluate an expression in the page and return its value. */
  async eval(expression, { timeoutMs = 20_000 } = {}) {
    const result = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      { timeoutMs }
    );
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails;
      const text = detail.exception?.description ?? detail.text ?? "evaluation failed";
      throw new Error(text);
    }
    return result.result?.value;
  }

  url() {
    return this.eval("location.href");
  }

  async waitFor(predicateExpression, { timeoutMs = 15_000, intervalMs = 100, label = "condition" } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await this.eval(predicateExpression);
        if (last) return last;
      } catch {
        /* page may be mid-navigation; keep polling */
      }
      await sleep(intervalMs);
    }
    throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`);
  }

  /** Wait until the URL's pathname starts with `prefix`. */
  waitForPath(prefix, opts = {}) {
    return this.waitFor(
      `location.pathname.startsWith(${JSON.stringify(prefix)})`,
      { label: `pathname ${prefix}`, ...opts }
    );
  }
}

export class Browser {
  constructor({ proc, conn, profileDir, port }) {
    this.proc = proc;
    this.conn = conn;
    this.profileDir = profileDir;
    this.port = port;
    this.closed = false;
  }

  static async launch({ headful = false, profileDir, windowSize = "1366,900", extraArgs = [] } = {}) {
    const chrome = findChrome();
    const dir = profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "amber-testcase-"));

    const args = [
      "--remote-debugging-port=0",
      `--user-data-dir=${dir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--disable-features=Translate,OptimizationHints,MediaRouter",
      "--metrics-recording-only",
      "--no-service-autorun",
      // The player autoplays. Without this the watch page sits on its "Start
      // playback" overlay and never opens the stream, which is the very traffic
      // this harness exists to measure.
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      `--window-size=${windowSize}`,
      ...(headful ? [] : ["--headless=new"]),
      ...extraArgs,
      "about:blank"
    ];

    const proc = spawn(chrome, args, { stdio: ["ignore", "pipe", "pipe"] });

    let stderr = "";
    proc.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
    });

    const exited = new Promise((resolve) => proc.once("exit", (code, signal) => resolve({ code, signal })));

    let conn;
    let port;
    try {
      const activePortFile = path.join(dir, "DevToolsActivePort");
      const activePort = await Promise.race([
        waitForFile(activePortFile),
        exited.then(({ code }) => {
          throw new Error(`Chrome exited early (code ${code}) before opening a debug port.\n${stderr}`);
        })
      ]);

      port = Number(activePort.split("\n")[0]);

      // The HTTP endpoint can lag the port file by a moment.
      let version;
      for (let attempt = 0; attempt < 60; attempt++) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/json/version`);
          version = await res.json();
          break;
        } catch {
          await sleep(250);
        }
      }
      if (!version) throw new Error(`Chrome debug endpoint on port ${port} never answered`);

      conn = await CDP.connect(version.webSocketDebuggerUrl);
    } catch (err) {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already dead */
      }
      throw err;
    }

    return new Browser({ proc, conn, profileDir: dir, port });
  }

  /** Open a new tab and attach to it. */
  async newPage() {
    const { targetId } = await this.conn.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.conn.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this.conn, sessionId);

    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Log.enable");
    await page.send("Network.enable", { maxTotalBufferSize: 64 * 1024 * 1024 });

    return page;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    try {
      this.proc.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    // Give it a beat, then make sure.
    await sleep(400);
    try {
      if (this.proc.exitCode == null) this.proc.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }
}
