// Request handling for the hosted admin. Web-standard Request/Response only;
// everything it needs from the outside (env, storage, fetch, clock) is passed in,
// so it can be tested without Netlify.

import {
  COOKIE_NAME, DUMMY_HASH, SESSION_SECONDS, clearFailures, clearedCookie, lockStatus, parseCookies, parseUsers,
  recordFailure, sessionCookie, sha256Hex, signSession, verifyPassword, verifySession, verifyTotp,
} from "./auth.js";
import { ConflictError, GithubError, createGithub } from "./github.js";
import { dayOf, readLive, readStats, recordHit } from "./stats.js";
import {
  CHAT_TYPES, HOURS_DAYS, HOURS_MODES, ISSUES_MAX, ISSUES_MIN, TIMEZONES, changeWarnings, defaultCommitMessage,
  serialize, stampUpdated, summarize, validate,
} from "./validate.js";

const MAX_ADMIN_BODY = 1_500_000;
const MAX_HIT_BODY = 2048;
const CSRF_HEADER = "x-aicrazed-admin";
const AUTHOR = { name: "aicrazed admin panel", email: "admin-panel@aicrazed.com" };
const GENERIC_LOGIN_ERROR = "Wrong username, password or code.";
const DAY_MS = 86400000;
const OPTIONS = {
  chatTypes: CHAT_TYPES, hoursModes: HOURS_MODES, hoursDays: HOURS_DAYS, timezones: TIMEZONES,
  issuesMin: ISSUES_MIN, issuesMax: ISSUES_MAX,
};
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
class ConfigError extends Error {}

// `ResponseClass` is injectable only because browsers (used to run the tests) hide Set-Cookie
// on a real Response; Netlify's runtime uses the real one.
const makeRespond = (ResponseClass) => (status, body, extra = {}) => {
  const headers = new Headers(Object.assign({ "Content-Type": "application/json; charset=utf-8" }, SECURITY_HEADERS));
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return new ResponseClass(status === 204 ? null : JSON.stringify(body), { status, headers });
};

function loadConfig(env) {
  const secret = env.SESSION_SECRET || "";
  if (secret.length < 32) throw new ConfigError("SESSION_SECRET is missing or shorter than 32 characters.");
  let users;
  try { users = parseUsers(env.ADMIN_USERS || ""); } catch (error) { throw new ConfigError(error.message); }
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) throw new ConfigError("GITHUB_TOKEN or GITHUB_REPO is missing.");
  return { secret, users, token: env.GITHUB_TOKEN, repo: env.GITHUB_REPO, branch: env.GITHUB_BRANCH || "main" };
}

function requireSameOrigin(req, url) {
  if (req.headers.get(CSRF_HEADER) !== "1") throw new HttpError(403, "Missing request header.");
  const origin = req.headers.get("origin");
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch (error) { host = null; }
    if (host !== url.host) throw new HttpError(403, "Cross-site request refused.");
  }
}

async function readJson(req, max) {
  if (!(req.headers.get("content-type") || "").includes("application/json")) throw new HttpError(415, "Send JSON.");
  if (Number(req.headers.get("content-length") || 0) > max) throw new HttpError(413, "That request is too large.");
  const text = await req.text();
  if (text.length > max) throw new HttpError(413, "That request is too large.");
  let value;
  try { value = JSON.parse(text); } catch (error) { throw new HttpError(400, "The request was not valid JSON."); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "The request must be a JSON object.");
  return value;
}

const allow = (req, ...methods) => {
  if (!methods.includes(req.method)) throw new HttpError(405, "Method not allowed.");
};

const cleanMessage = (text) => String(text || "").replace(/[\x00-\x1f\x7f]+/g, " ").split(/\s+/).filter(Boolean).join(" ").slice(0, 200);

export function createApp(deps) {
  const respond = makeRespond(deps.Response || Response);
  const github = (cfg) => createGithub({ fetch: deps.fetch, token: cfg.token, repo: cfg.repo, branch: cfg.branch });

  async function sessionUser(req, cfg, nowSec) {
    const token = parseCookies(req.headers.get("cookie"))[COOKIE_NAME];
    const payload = await verifySession(token, cfg.secret, nowSec);
    return payload && cfg.users.has(payload.u) ? payload.u : null;
  }

  async function login(req, url, context, cfg, now) {
    allow(req, "POST");
    requireSameOrigin(req, url);
    const body = await readJson(req, 4096);
    const username = String(body.user || "").trim().toLowerCase().slice(0, 64);
    const password = String(body.password || "").slice(0, 256);
    const code = String(body.code || "").trim();
    const kv = deps.getKv();
    const keys = [await sha256Hex(`${cfg.secret}|ip|${context.ip || "unknown"}`), await sha256Hex(`${cfg.secret}|user|${username}`)];
    for (const key of keys) {
      const lock = await lockStatus(kv, key, now);
      if (lock.locked) return respond(429, { error: "Too many attempts. Try again later.", retryAfter: lock.retryAfterSec }, { "Retry-After": String(lock.retryAfterSec) });
    }
    const fail = async () => {
      for (const key of keys) await recordFailure(kv, key, now);
      return respond(401, { error: GENERIC_LOGIN_ERROR });
    };
    const entry = cfg.users.get(username);
    const passwordOk = await verifyPassword(password, entry ? entry.hash : DUMMY_HASH, deps.passwordOptions);
    if (!entry || !passwordOk) return fail();
    if (entry.totp) {
      if (!code) return respond(401, { error: "Enter the 6-digit code from your authenticator app.", needCode: true });
      const step = await verifyTotp(entry.totp, code, Math.floor(now / 1000));
      const last = await kv.get(`totp/${entry.name}`);
      if (step === null || (last && last.value >= step)) return fail();
      await kv.set(`totp/${entry.name}`, step);
    }
    for (const key of keys) await clearFailures(kv, key);
    const token = await signSession({ u: entry.name, exp: Math.floor(now / 1000) + SESSION_SECONDS, v: 1 }, cfg.secret);
    return respond(200, { user: entry.name }, { "Set-Cookie": sessionCookie(token) });
  }

  async function saveData(req, url, cfg, user, now) {
    requireSameOrigin(req, url);
    const body = await readJson(req, MAX_ADMIN_BODY);
    if (body.data === null || typeof body.data !== "object" || typeof body.sha !== "string") throw new HttpError(400, "Send the data and the version you loaded.");
    const repo = github(cfg);
    const current = await repo.read();
    if (current.sha !== body.sha) throw new HttpError(409, "The data changed on GitHub since you opened it. Reload the page and redo your edit.", { conflict: true });
    const old = JSON.parse(current.text);
    const stamped = stampUpdated(old, body.data, dayOf(now));
    // One day of slack: the person editing may already be on tomorrow's date (for example India).
    const report = validate(stamped, dayOf(now + DAY_MS));
    if (report.errors.length) throw new HttpError(422, "The data has errors.", { errors: report.errors, warnings: report.warnings });
    const text = serialize(stamped);
    const warnings = report.warnings.concat(changeWarnings(old, stamped));
    if (text === current.text) return respond(200, { sha: current.sha, data: stamped, warnings, unchanged: true });
    const message = `${cleanMessage(body.message) || defaultCommitMessage(summarize(old, stamped))} (by ${user})`;
    const written = await repo.write({ text, sha: current.sha, message, author: AUTHOR });
    return respond(200, { sha: written.sha, data: stamped, warnings, commit: written.commit });
  }

  async function admin(req, url, context, path) {
    const cfg = loadConfig(deps.env);
    const now = deps.now();
    if (path === "/api/admin/login") return login(req, url, context, cfg, now);
    if (path === "/api/admin/logout") {
      allow(req, "POST");
      requireSameOrigin(req, url);
      return respond(200, { ok: true }, { "Set-Cookie": clearedCookie() });
    }
    const user = await sessionUser(req, cfg, Math.floor(now / 1000));
    if (path === "/api/admin/session") {
      allow(req, "GET");
      return respond(user ? 200 : 401, { user });
    }
    if (!user) throw new HttpError(401, "Please sign in.");
    if (path === "/api/admin/data") {
      allow(req, "GET", "PUT");
      if (req.method === "PUT") return saveData(req, url, cfg, user, now);
      const file = await github(cfg).read();
      let data;
      try { data = JSON.parse(file.text); } catch (error) { throw new HttpError(502, "The data file on GitHub is not valid JSON."); }
      return respond(200, { data, sha: file.sha, options: OPTIONS, user });
    }
    if (path === "/api/admin/live") {
      allow(req, "GET");
      return respond(200, await readLive(deps.getKv(), now));
    }
    if (path === "/api/admin/visitors") {
      allow(req, "GET");
      const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get("days") || "30", 10) || 30));
      return respond(200, await readStats(deps.getKv(), now, days));
    }
    throw new HttpError(404, "Not found.");
  }

  async function hit(req, url, context) {
    allow(req, "POST");
    const optedOut = req.headers.get("sec-gpc") === "1" || req.headers.get("dnt") === "1";
    const origin = req.headers.get("origin");
    let sameSite = true;
    if (origin) {
      try { sameSite = new URL(origin).host === url.host; } catch (error) { sameSite = false; }
    }
    const secret = deps.env.SESSION_SECRET || "";
    if (optedOut || !sameSite || secret.length < 32) return respond(204);
    const text = await req.text();
    if (text.length > MAX_HIT_BODY) return respond(204);
    let body = null;
    try { body = JSON.parse(text); } catch (error) { return respond(204); }
    if (body === null || typeof body !== "object") return respond(204);
    await recordHit(
      { kv: deps.getKv(), nowMs: deps.now(), secret, ownHost: url.host },
      {
        path: body.p, referrer: body.r, ip: context.ip, userAgent: req.headers.get("user-agent") || "",
        country: context.geo && context.geo.country ? context.geo.country.code : "",
      },
    );
    return respond(204);
  }

  return async function handle(req, context = {}) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/api/hit") return await hit(req, url, context);
      if (path.startsWith("/api/admin/")) return await admin(req, url, context, path);
      return respond(404, { error: "Not found." });
    } catch (error) {
      if (error instanceof HttpError) return respond(error.status, Object.assign({}, error.extra, { error: error.message }), error.status === 405 ? { Allow: "GET, POST, PUT" } : {});
      if (error instanceof ConflictError) return respond(409, { error: "The data changed on GitHub since you opened it. Reload the page and redo your edit.", conflict: true });
      if (error instanceof GithubError) return respond(502, { error: error.message });
      if (error instanceof ConfigError) {
        console.error("Admin is not configured:", error.message);
        return respond(503, { error: "The admin is not set up yet. Follow docs/admin-setup.md.", setup: true });
      }
      console.error("Unhandled admin error:", error && error.stack ? error.stack : error);
      return respond(500, { error: "Something went wrong. Check the function logs in Netlify." });
    }
  };
}
