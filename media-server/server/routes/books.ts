import type { FastifyInstance } from "fastify";
import { db, type BookRow } from "../db";
import { resolveMediaPath } from "../lib/paths";
import { downloadsAllowed, serveFileWithRanges } from "../lib/serve-file";

const SORTS: Record<string, string> = {
  recent: "created_at DESC, id DESC",
  title: "title COLLATE NOCASE ASC",
  author: "author COLLATE NOCASE ASC, title COLLATE NOCASE ASC",
  size: "file_bytes DESC"
};

/**
 * The book library.
 *
 * The reader itself is the browser's: a PDF is served with the right content
 * type and honest ranges, and the page puts it in an iframe. That means no
 * pdf.js in the bundle, no rendering work on the Raspberry Pi, and page layout,
 * zoom, search, printing and text selection all behave exactly as the viewer's
 * own PDF tooling already does.
 */
export default async function bookRoutes(app: FastifyInstance) {
  app.get("/books", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: (string | number)[] = [];

    if (q.q?.trim()) {
      where.push("(title LIKE ? COLLATE NOCASE OR author LIKE ? COLLATE NOCASE)");
      const needle = `%${q.q.trim()}%`;
      params.push(needle, needle);
    }
    if (q.author?.trim()) {
      where.push("author = ? COLLATE NOCASE");
      params.push(q.author.trim());
    }

    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const orderBy = SORTS[q.sort ?? "recent"] ?? SORTS.recent;
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    const page = Math.max(Number(q.page ?? 1) || 1, 1);
    const offset = (page - 1) * limit;

    const total = (db.prepare(`SELECT COUNT(*) AS n FROM books ${clause}`).get(...params) as { n: number }).n;
    const books = db.prepare(
      `SELECT * FROM books ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
    ).all(...params, limit, offset) as BookRow[];

    return { total, page, limit, books };
  });

  /** The distinct authors, for the filter on the books page. */
  app.get("/books/authors", async () => db.prepare(`
    SELECT author AS name, COUNT(*) AS count FROM books
    WHERE author != ''
    GROUP BY author COLLATE NOCASE
    ORDER BY author COLLATE NOCASE
  `).all());

  app.get("/books/:id", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid book id" });
    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow | undefined;
    if (!book) return reply.code(404).send({ error: "Book not found" });
    return book;
  });

  /**
   * The PDF, for the reader to load.
   *
   * `application/pdf` with `inline` disposition is what makes the browser open
   * its viewer inside the iframe instead of downloading the file, and the ranges
   * are what let that viewer jump straight to a page near the end of a 300-page
   * document without reading everything before it.
   */
  app.get("/books/:id/file", async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid book id" });

    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow | undefined;
    if (!book) return reply.code(404).send({ error: "Book not found" });

    const absolute = resolveMediaPath(book.file_path);
    if (!absolute) {
      req.log.error({ id, filePath: book.file_path }, "book path escaped the media root");
      return reply.code(400).send({ error: "Invalid media path" });
    }

    return serveFileWithRanges(req, reply, absolute, {
      contentType: "application/pdf",
      downloadName: `${book.title}.pdf`,
      missingMessage: "The book file is missing from the server"
    });
  });

  /**
   * The same PDF, saved rather than opened.
   *
   * Identical bytes; only the disposition changes. It exists because the
   * browser's viewer — which is what the reader route relies on — has no reliable
   * save button of its own on a phone, and a document worth reading is often a
   * document worth keeping.
   */
  app.get("/books/:id/download", async (req, reply) => {
    if (!downloadsAllowed()) {
      return reply.code(403).send({ error: "Downloads are switched off for this library" });
    }

    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Invalid book id" });

    const book = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as BookRow | undefined;
    if (!book) return reply.code(404).send({ error: "Book not found" });

    const absolute = resolveMediaPath(book.file_path);
    if (!absolute) {
      req.log.error({ id, filePath: book.file_path }, "book path escaped the media root");
      return reply.code(400).send({ error: "Invalid media path" });
    }

    return serveFileWithRanges(req, reply, absolute, {
      contentType: "application/pdf",
      downloadName: `${book.title}.pdf`,
      disposition: "attachment",
      missingMessage: "The book file is missing from the server"
    });
  });
}
