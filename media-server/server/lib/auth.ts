import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config";

export const SESSION_COOKIE = "ac_admin";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

function hmac(payload: string): string {
  return crypto.createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
}

/** Build a signed token of the form `admin.<expiry>.<signature>`. */
export function createSessionToken(): string {
  const payload = `admin.${Date.now() + SESSION_TTL_MS}`;
  return `${payload}.${hmac(payload)}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [subject, expiry, signature] = parts;
  if (subject !== "admin") return false;

  const expected = hmac(`${subject}.${expiry}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  const expiresAt = Number(expiry);
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

export function setSessionCookie(reply: FastifyReply): void {
  reply.setCookie(SESSION_COOKIE, createSessionToken(), {
    path: "/",
    httpOnly: true,
    sameSite: "strict",
    maxAge: Math.floor(SESSION_TTL_MS / 1000)
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

export function isAdmin(req: FastifyRequest): boolean {
  return verifySessionToken(req.cookies?.[SESSION_COOKIE]);
}

/** Constant-time password comparison. */
export function checkPassword(supplied: string): boolean {
  const a = Buffer.from(String(supplied ?? ""));
  const b = Buffer.from(config.adminPassword);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
