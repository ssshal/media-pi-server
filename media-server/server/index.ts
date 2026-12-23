import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import fs from "node:fs";
import path from "node:path";

import { config, ensureDirectories, auditConfig } from "./config";
import { migrate } from "./db";
import { startMetrics } from "./lib/metrics";
import publicRoutes from "./routes/public";
import streamRoutes from "./routes/stream";
import musicRoutes from "./routes/music";
import bookRoutes from "./routes/books";
import adminRoutes from "./routes/admin";

async function main() {
  ensureDirectories();
  migrate();

  // The resource collector for the admin Server status page. Started *after*
  // migrate(), never at import: it writes to `metrics_samples`, and the migration
  // is what creates that table. It reads `/proc` and writes one row a minute.
  startMetrics();

  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "info" },
    // JSON bodies stay small; the video upload path is a raw stream and is not
    // subject to this limit, so a film is never buffered in memory.
    bodyLimit: 8 * 1024 * 1024,
    trustProxy: true
  });

  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: "1 minute",
    allowList: []
  });

  // Raw chunk uploads arrive as application/octet-stream and are piped straight
  // to disk by the route handler.
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => {
    done(null, payload);
  });

  await app.register(publicRoutes, { prefix: "/api" });
  await app.register(streamRoutes, { prefix: "/api" });
  // Music and books are public in exactly the way the film library is: anyone
  // who can reach the site can stream and read. Only the admin area is gated.
  await app.register(musicRoutes, { prefix: "/api" });
  await app.register(bookRoutes, { prefix: "/api" });
  await app.register(adminRoutes, { prefix: "/api/admin" });

  // Posters, backdrops and people photos. `immutable` is safe because filenames
  // are derived from the slug and replaced rather than mutated in place.
  await app.register(fastifyStatic, {
    root: config.assetsRoot,
    prefix: "/media/",
    decorateReply: false,
    cacheControl: true,
    maxAge: "7d"
  });

  // The built single-page app.
  //
  // This registration is the one that decorates `reply.sendFile`, which the
  // not-found handler below needs to serve index.html for client-side routes.
  // Only one @fastify/static registration may decorate the reply.
  const distDir = path.resolve(process.cwd(), "dist");
  if (fs.existsSync(distDir)) {
    await app.register(fastifyStatic, {
      root: distDir,
      prefix: "/",
      wildcard: false,
      cacheControl: false,
      etag: false,
      lastModified: false
    });

    // Client-side routing: any non-API GET falls through to index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api") || req.url.startsWith("/media")) {
        return reply.code(404).send({ error: "Not found" });
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return reply.code(404).send({ error: "Not found" });
      }
      return reply.sendFile("index.html");
    });
  } else {
    app.log.warn("dist/ not found — run 'npm run build' or use the Vite dev server on :5173");
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api") || req.url.startsWith("/media")) {
        return reply.code(404).send({ error: "Not found" });
      }
      return reply.code(404).send({ error: "API only: the UI dev server is on http://localhost:5173" });
    });
  }

  for (const warning of auditConfig()) app.log.warn(warning);

  await app.listen({ port: config.port, host: config.host });

  app.log.info("media root : " + config.mediaRoot);
  app.log.info("inbox      : " + config.inboxRoot);
  app.log.info("cache      : " + config.assetsRoot);
  app.log.info("database   : " + config.dbPath);

  const shutdown = async (signal: string) => {
    app.log.info("received " + signal + ", shutting down");
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
