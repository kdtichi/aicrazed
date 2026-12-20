// Privacy-friendly visitor counting. No cookies, no IP addresses stored.
// Per UTC day we keep one small JSON document of counters, updated with
// compare-and-swap, plus a one-day anonymous marker per visitor (a salted hash
// that cannot be reversed and is deleted the next day) to count unique visitors.

import { sha256Hex } from "./auth.js";

// Live view: one tiny counter document per minute (page counts only, no identifiers),
// kept for about an hour and then deleted.

export const DIMENSION_LIMITS = { pages: 150, refs: 80, countries: 80 };
export const OTHER = "(other)";
const BOT_RE = /bot|crawl|spider|slurp|headless|preview|monitor|curl\/|wget|python-requests|axios|go-http|java\/|facebookexternalhit|lighthouse|pingdom|uptime/i;
const MOBILE_RE = /mobi|android|iphone|ipad|ipod/i;
const DAY_MS = 86400000;
const PRUNE_LIMIT = 300;
const WRITE_ATTEMPTS = 14;
const BACKOFF_MS = 12;
const MINUTE_MS = 60000;
export const LIVE_KEEP_MINUTES = 60;
export const LIVE_MINUTES = 30;
const LIVE_PAGE_LIMIT = 40;
const LIVE_WRITE_ATTEMPTS = 6;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const minuteOf = (ms) => new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString().slice(0, 16);

export function cleanPath(raw) {
  if (typeof raw !== "string") return null;
  let path = raw.split("?")[0].split("#")[0];
  if (!/^\/[A-Za-z0-9/_\-.~%]{0,198}$/.test(path)) return null;
  path = path.replace(/index\.html$/, "");
  if (path.startsWith("/admin") || path.startsWith("/api")) return null;
  if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) path += "/";
  return path;
}

export function cleanReferrer(raw, ownHost) {
  if (typeof raw !== "string" || raw === "") return "direct";
  let url;
  try { url = new URL(raw); } catch (error) { return "direct"; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "direct";
  const host = url.hostname.replace(/^www\./, "").toLowerCase().slice(0, 60);
  const own = String(ownHost).replace(/^www\./, "").toLowerCase().split(":")[0];
  return host === "" || host === own ? "direct" : host;
}

export function classifyAgent(userAgent) {
  if (!userAgent || BOT_RE.test(userAgent)) return "bot";
  return MOBILE_RE.test(userAgent) ? "mobile" : "desktop";
}

export const emptyDay = (day) => ({ day, views: 0, uniques: 0, bots: 0, pages: {}, refs: {}, countries: {}, devices: { mobile: 0, desktop: 0 } });

function bump(counts, key, limit) {
  const name = key in counts || Object.keys(counts).length < limit ? key : OTHER;
  return Object.assign({}, counts, { [name]: (counts[name] || 0) + 1 });
}

// Pure: returns a new document.
export function applyHit(doc, hit) {
  if (hit.device === "bot") return Object.assign({}, doc, { bots: doc.bots + 1 });
  return Object.assign({}, doc, {
    views: doc.views + 1,
    uniques: doc.uniques + (hit.unique ? 1 : 0),
    pages: bump(doc.pages, hit.path, DIMENSION_LIMITS.pages),
    refs: bump(doc.refs, hit.referrer, DIMENSION_LIMITS.refs),
    countries: bump(doc.countries, hit.country, DIMENSION_LIMITS.countries),
    devices: Object.assign({}, doc.devices, { [hit.device]: doc.devices[hit.device] + 1 }),
  });
}

async function pruneOld(kv, day) {
  const keys = (await kv.list("u/")).filter((key) => !key.startsWith(`u/${day}/`)).slice(0, PRUNE_LIMIT);
  for (const key of keys) await kv.delete(key);
}

async function pruneLive(kv, nowMs) {
  const oldest = `m/${minuteOf(nowMs - LIVE_KEEP_MINUTES * MINUTE_MS)}`;
  const stale = (await kv.list("m/")).filter((key) => key < oldest).slice(0, PRUNE_LIMIT);
  for (const key of stale) await kv.delete(key);
}

// Best effort: a lost live count must never lose or delay the real daily count.
async function recordLive(deps, path) {
  const key = `m/${minuteOf(deps.nowMs)}`;
  for (let attempt = 0; attempt < LIVE_WRITE_ATTEMPTS; attempt += 1) {
    const current = await deps.kv.get(key);
    const base = current ? current.value : { views: 0, pages: {} };
    const next = { views: base.views + 1, pages: bump(base.pages, path, LIVE_PAGE_LIMIT) };
    const written = await deps.kv.set(key, next, current ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
    if (written.modified) {
      if (!current) await pruneLive(deps.kv, deps.nowMs);
      return;
    }
    await (deps.sleep || sleep)(Math.random() * BACKOFF_MS * (attempt + 1));
  }
}

// input: { path, referrer, ip, userAgent, country }; deps: { kv, nowMs, secret, ownHost }
export async function recordHit(deps, input) {
  const path = cleanPath(input.path);
  if (path === null) return { recorded: false, reason: "path" };
  const device = classifyAgent(input.userAgent);
  const day = dayOf(deps.nowMs);
  let unique = false;
  if (device !== "bot") {
    const visitor = await sha256Hex(`${deps.secret}|${day}|${input.ip || "unknown"}|${input.userAgent}`);
    unique = (await deps.kv.set(`u/${day}/${visitor}`, 1, { onlyIfNew: true })).modified;
  }
  const hit = {
    path,
    device,
    unique,
    referrer: cleanReferrer(input.referrer, deps.ownHost),
    country: /^[A-Z]{2}$/.test(input.country || "") ? input.country : "??",
  };
  const key = `d/${day}`;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const current = await deps.kv.get(key);
    const next = applyHit(current ? current.value : emptyDay(day), hit);
    const written = await deps.kv.set(key, next, current ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
    if (written.modified) {
      if (!current) await pruneOld(deps.kv, day);
      if (device !== "bot") {
        try { await recordLive(deps, path); } catch (error) { /* live view is optional */ }
      }
      return { recorded: true };
    }
    // Another hit won the race: wait a random moment so competing writers spread out.
    await (deps.sleep || sleep)(Math.random() * BACKOFF_MS * (attempt + 1));
  }
  return { recorded: false, reason: "busy" };
}

function mergeCounts(docs, field) {
  const total = {};
  for (const doc of docs) for (const [key, count] of Object.entries(doc[field] || {})) total[key] = (total[key] || 0) + count;
  return Object.entries(total).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15).map(([name, count]) => ({ name, count }));
}

const sum = (docs, field) => docs.reduce((acc, doc) => acc + (doc[field] || 0), 0);

export async function readStats(kv, nowMs, days) {
  const dayList = Array.from({ length: days }, (_, i) => dayOf(nowMs - (days - 1 - i) * DAY_MS));
  const found = await Promise.all(dayList.map(async (day) => {
    const entry = await kv.get(`d/${day}`);
    return entry ? entry.value : emptyDay(day);
  }));
  const recent = (n) => found.slice(-n);
  const totals = (docs) => ({ views: sum(docs, "views"), uniques: sum(docs, "uniques"), bots: sum(docs, "bots") });
  return {
    days,
    series: found.map((d) => ({ day: d.day, views: d.views, uniques: d.uniques, bots: d.bots })),
    today: totals(recent(1)),
    last7: totals(recent(7)),
    total: totals(found),
    pages: mergeCounts(found, "pages"),
    referrers: mergeCounts(found, "refs"),
    countries: mergeCounts(found, "countries"),
    devices: mergeCounts(found, "devices"),
  };
}

// The last `minutes` minutes, oldest first, for the live panel.
export async function readLive(kv, nowMs, minutes = LIVE_MINUTES) {
  const slots = Array.from({ length: minutes }, (_, i) => minuteOf(nowMs - (minutes - 1 - i) * MINUTE_MS));
  const docs = await Promise.all(slots.map(async (slot) => {
    const entry = await kv.get(`m/${slot}`);
    return entry ? entry.value : { views: 0, pages: {} };
  }));
  const series = slots.map((slot, i) => ({ minute: slot, views: docs[i].views }));
  const last5 = docs.slice(-5);
  return {
    minutes,
    series,
    last5: sum(last5, "views"),
    total: sum(docs, "views"),
    pages: mergeCounts(docs, "pages").slice(0, 10),
    pages5: mergeCounts(last5, "pages").slice(0, 10),
    updated: new Date(nowMs).toISOString(),
  };
}
