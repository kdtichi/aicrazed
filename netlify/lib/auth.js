// Passwords, signed sessions, two-step codes (TOTP) and lockouts.
// Web-standard APIs only (crypto.subtle, TextEncoder), so it runs in Netlify
// Functions and in a browser test page.

export const COOKIE_NAME = "__Host-aicrazed_admin";
export const SESSION_SECONDS = 8 * 60 * 60;
export const MIN_ITERATIONS = 210000;
export const MAX_FAILURES = 5;
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const LOCK_MS = 15 * 60 * 1000;
// Same cost as a real hash, so an unknown username takes as long as a wrong password.
export const DUMMY_HASH = "pbkdf2$600000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const encoder = new TextEncoder();
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function b64urlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text) {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i] ^ b[i];
  return difference === 0;
}

async function hmac(secret, data, hash = "SHA-256") {
  const key = await crypto.subtle.importKey("raw", typeof secret === "string" ? encoder.encode(secret) : secret, { name: "HMAC", hash }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, typeof data === "string" ? encoder.encode(data) : data));
}

export async function sha256Hex(text, length = 32) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, length);
}

// ---------- passwords ----------

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256));
}

export async function hashPassword(password, { salt, iterations = 600000 }) {
  const hash = await derive(password, salt, iterations);
  return ["pbkdf2", iterations, b64urlEncode(salt), b64urlEncode(hash)].join("$");
}

export async function verifyPassword(password, stored, { minIterations = MIN_ITERATIONS } = {}) {
  const parts = typeof stored === "string" ? stored.split("$") : [];
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < minIterations || iterations > 5000000) return false;
  try {
    const expected = b64urlDecode(parts[3]);
    const actual = await derive(password, b64urlDecode(parts[2]), iterations);
    return constantTimeEqual(actual, expected);
  } catch (error) {
    return false;
  }
}

// ---------- sessions ----------

export async function signSession(payload, secret) {
  const body = b64urlEncode(encoder.encode(JSON.stringify(payload)));
  return body + "." + b64urlEncode(await hmac(secret, body));
}

export async function verifySession(token, secret, nowSec) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const expected = await hmac(secret, parts[0]);
    if (!constantTimeEqual(b64urlDecode(parts[1]), expected)) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    if (!payload || typeof payload.u !== "string" || typeof payload.exp !== "number" || payload.exp <= nowSec) return null;
    return payload;
  } catch (error) {
    return null;
  }
}

export function parseCookies(header) {
  const cookies = {};
  for (const piece of (header || "").split(";")) {
    const index = piece.indexOf("=");
    if (index > 0) cookies[piece.slice(0, index).trim()] = piece.slice(index + 1).trim();
  }
  return cookies;
}

export const sessionCookie = (token) => `${COOKIE_NAME}=${token}; Max-Age=${SESSION_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Strict`;
export const clearedCookie = () => `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`;

// ---------- users ----------

// ADMIN_USERS is JSON: {"rameez": {"hash": "pbkdf2$...", "totp": "BASE32SECRET"}} (totp optional).
export function parseUsers(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch (error) { throw new Error("ADMIN_USERS is not valid JSON."); }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    throw new Error("ADMIN_USERS must list at least one user.");
  }
  const users = new Map();
  for (const [name, entry] of Object.entries(parsed)) {
    const hash = typeof entry === "string" ? entry : entry && entry.hash;
    if (typeof hash !== "string" || !hash.startsWith("pbkdf2$")) throw new Error("ADMIN_USERS: user '" + name + "' has no valid password hash.");
    users.set(name.toLowerCase(), { name: name.toLowerCase(), hash, totp: entry && entry.totp ? String(entry.totp) : null });
  }
  return users;
}

// ---------- two-step codes (RFC 6238, SHA-1, 30 s) ----------

export function base32Decode(text) {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  const out = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error("Not a valid base32 secret.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

export async function totpCode(secretBase32, counter, digits = 6) {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const signature = await hmac(base32Decode(secretBase32), new Uint8Array(buffer), "SHA-1");
  const offset = signature[19] & 0xf;
  const binary = ((signature[offset] & 0x7f) << 24) | (signature[offset + 1] << 16) | (signature[offset + 2] << 8) | signature[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, "0");
}

// Returns the matching 30-second step number, or null. Callers store it to refuse replays.
export async function verifyTotp(secretBase32, code, nowSec, window = 1) {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(nowSec / 30);
  for (let offset = -window; offset <= window; offset += 1) {
    const expected = await totpCode(secretBase32, current + offset);
    if (constantTimeEqual(encoder.encode(expected), encoder.encode(code))) return current + offset;
  }
  return null;
}

// ---------- lockouts ----------

export async function lockStatus(kv, key, nowMs) {
  const entry = await kv.get("rl/" + key);
  if (entry && entry.value.lockedUntil > nowMs) {
    return { locked: true, retryAfterSec: Math.ceil((entry.value.lockedUntil - nowMs) / 1000) };
  }
  return { locked: false, retryAfterSec: 0 };
}

export async function recordFailure(kv, key, nowMs) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const entry = await kv.get("rl/" + key);
    const fails = (entry ? entry.value.fails : []).filter((t) => nowMs - t < FAILURE_WINDOW_MS).concat([nowMs]);
    const next = { fails, lockedUntil: fails.length >= MAX_FAILURES ? nowMs + LOCK_MS : 0 };
    const written = await kv.set("rl/" + key, next, entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true });
    if (written.modified) return next;
  }
  return null;
}

export async function clearFailures(kv, key) {
  await kv.delete("rl/" + key);
}
