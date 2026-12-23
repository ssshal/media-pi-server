/**
 * A minimal Chrome DevTools Protocol client.
 *
 * Why hand-rolled instead of Playwright: this scenario is a *request-volume and
 * timing* bug, not a UI assertion. The harness needs raw access to console
 * errors, unhandled exceptions, every network request with its status and
 * `x-ratelimit-*` headers, and the browser's real back button — all of which are
 * CDP primitives. Keeping it to zero dependencies means Node 24 (which ships
 * `fetch` and `WebSocket`) plus an installed Chrome is the whole requirement, so
 * it runs anywhere without touching the project's lockfile.
 */

const DEBUG = process.env.TESTCASE_DEBUG === "1";

/** A CDP call that never answers is worse than one that fails loudly. */
const DEFAULT_TIMEOUT_MS = 30_000;

export class CDP {
  #ws;
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map();
  #closed = false;

  constructor(ws) {
    this.#ws = ws;

    ws.addEventListener("message", (event) => this.#onMessage(event.data));
    ws.addEventListener("close", () => {
      this.#closed = true;
      for (const [, pending] of this.#pending) pending.reject(new Error("CDP socket closed"));
      this.#pending.clear();
    });
  }

  static async connect(wsUrl, { timeoutMs = 15_000 } = {}) {
    const ws = new WebSocket(wsUrl);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out connecting to ${wsUrl}`)), timeoutMs);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`WebSocket error connecting to ${wsUrl}`));
        },
        { once: true }
      );
    });

    return new CDP(ws);
  }

  get isClosed() {
    return this.#closed;
  }

  #onMessage(raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === "string" ? raw : raw.toString());
    } catch {
      return;
    }

    // A response to one of our calls.
    if (message.id != null && this.#pending.has(message.id)) {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) {
        const data = message.error.data ? ` — ${message.error.data}` : "";
        pending.reject(new Error(`${message.error.message}${data}`));
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }

    // An event.
    if (message.method) {
      const handlers = this.#listeners.get(message.method);
      if (!handlers) return;
      for (const handler of handlers) {
        try {
          handler(message.params ?? {}, message.sessionId);
        } catch (err) {
          if (DEBUG) console.error(`[cdp] handler for ${message.method} threw:`, err);
        }
      }
    }
  }

  /** Subscribe to a CDP event. Returns an unsubscribe function. */
  on(method, handler) {
    if (!this.#listeners.has(method)) this.#listeners.set(method, new Set());
    this.#listeners.get(method).add(handler);
    return () => this.#listeners.get(method)?.delete(handler);
  }

  send(method, params = {}, sessionId, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (this.#closed) return Promise.reject(new Error("CDP socket is closed"));

    const id = this.#nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });

      try {
        this.#ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    try {
      this.#ws.close();
    } catch {
      /* already gone */
    }
  }
}
