import { assert, assertEqual } from "./harness.js";
import { createApp } from "../netlify/lib/app.js";
import { hashPassword, totpCode, COOKIE_NAME, MAX_FAILURES } from "../netlify/lib/auth.js";
import { memoryKv } from "../netlify/lib/kv.js";
import { serialize } from "../netlify/lib/validate.js";
import { fakeGithub } from "./github.test.js";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const PASSWORD = "correct horse battery";
const TOKEN = "ghp_SECRET_TOKEN_VALUE";
const SECRET = "s".repeat(40);
const HOST = "https://aicrazed.com";
const LAPTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const clone = (v) => JSON.parse(JSON.stringify(v));

// Browsers refuse to carry Cookie, Origin and Sec-* headers on a real Request, and hide
// Set-Cookie on a real Response. Netlify's runtime has no such limit, so the tests use
// plain stand-ins that behave like the server-side objects.
class FakeRequest {
  constructor(url, init = {}) { this.url = url; this.method = init.method || "GET"; this.headers = new Headers(init.headers || {}); this._body = init.body === undefined ? "" : init.body; }
  async text() { return this._body; }
}
class FakeResponse {
  constructor(body, init) { this._body = body; this.status = init.status; this.headers = init.headers; }
  async text() { return this._body === null ? "" : this._body; }
}

async function world(vectors, { users = null, time = { now: NOW }, githubText = null } = {}) {
  const salt = Uint8Array.from(vectors.auth.salt_bytes);
  const hash = await hashPassword(PASSWORD, { salt, iterations: 1000 });
  const github = fakeGithub({ text: githubText === null ? serialize(vectors.base) : githubText });
  const kv = memoryKv();
  const env = {
    SESSION_SECRET: SECRET, GITHUB_TOKEN: TOKEN, GITHUB_REPO: "kdtichi/aicrazed",
    ADMIN_USERS: JSON.stringify(users || { rameez: { hash }, harsh: { hash, totp: vectors.auth.totp.secret_base32 } }),
  };
  const app = createApp({ env, fetch: github.doFetch, now: () => time.now, getKv: () => kv, passwordOptions: { minIterations: 1 }, Response: FakeResponse });

  async function call(method, path, { body, cookie, headers = {}, ip = "1.1.1.1", csrf = true, origin = HOST, contentType = "application/json" } = {}) {
    const sent = Object.assign({}, headers);
    if (body !== undefined && contentType) sent["Content-Type"] = contentType;
    if (csrf) sent["X-AICrazed-Admin"] = "1";
    if (origin) sent.Origin = origin;
    if (cookie) sent.Cookie = cookie;
    const init = { method, headers: sent };
    if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
    const response = await app(new FakeRequest(HOST + path, init), { ip, geo: { country: { code: "US" } } });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    return { status: response.status, json, text, headers: response.headers };
  }
  async function signIn(user = "rameez", extra = {}) {
    const response = await call("POST", "/api/admin/login", { body: Object.assign({ user, password: PASSWORD }, extra), ip: extra.ip });
    const setCookie = response.headers.get("set-cookie") || "";
    return Object.assign(response, { cookie: setCookie.split(";")[0] });
  }
  return { call, signIn, github, kv, env, time, app };
}

export async function tests() {
  const vectors = await (await fetch("/tests/vectors/validate_vectors.json")).json();
  vectors.auth = await (await fetch("/tests/vectors/auth_vectors.json")).json();
  const list = [];
  const add = (name, fn) => list.push({ name, fn });

  add("not configured: 503 with no details", async () => {
    const app = createApp({ env: {}, fetch: () => { throw new Error("no"); }, now: () => NOW, getKv: () => memoryKv(), Response: FakeResponse });
    const response = await app(new FakeRequest(HOST + "/api/admin/session"), {});
    assertEqual(response.status, 503);
    const text = await response.text();
    assert(!/SESSION_SECRET|ADMIN_USERS|GITHUB/.test(text), "must not reveal which setting is missing: " + text);
  });

  add("unknown paths are 404 and every response is no-store", async () => {
    const w = await world(vectors);
    const r = await w.call("GET", "/api/nothing");
    assertEqual(r.status, 404);
    assertEqual(r.headers.get("cache-control"), "no-store");
    assertEqual(r.headers.get("x-content-type-options"), "nosniff");
  });

  add("session: signed out, then signed in", async () => {
    const w = await world(vectors);
    assertEqual([(await w.call("GET", "/api/admin/session")).status, (await w.call("GET", "/api/admin/session")).json.user], [401, null]);
    const login = await w.signIn();
    assertEqual(login.status, 200);
    const flags = login.headers.get("set-cookie");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", COOKIE_NAME]) assert(flags.includes(flag), flag + " missing in " + flags);
    const me = await w.call("GET", "/api/admin/session", { cookie: login.cookie });
    assertEqual([me.status, me.json.user], [200, "rameez"]);
  });

  add("wrong password and unknown user get the same answer", async () => {
    const w = await world(vectors);
    const wrong = await w.call("POST", "/api/admin/login", { body: { user: "rameez", password: "nope nope nope" } });
    const unknown = await w.call("POST", "/api/admin/login", { body: { user: "nobody", password: PASSWORD } });
    assertEqual([wrong.status, unknown.status], [401, 401]);
    assertEqual(wrong.text, unknown.text);
    assert(!wrong.headers.get("set-cookie"), "no cookie on failure");
  });

  add("login refuses requests without the custom header or from another site", async () => {
    const w = await world(vectors);
    assertEqual((await w.call("POST", "/api/admin/login", { body: { user: "rameez", password: PASSWORD }, csrf: false })).status, 403);
    assertEqual((await w.call("POST", "/api/admin/login", { body: { user: "rameez", password: PASSWORD }, origin: "https://evil.example" })).status, 403);
    assertEqual((await w.call("POST", "/api/admin/login", { body: "user=rameez", contentType: "text/plain" })).status, 415);
    assertEqual((await w.call("POST", "/api/admin/login", { body: "{not json" })).status, 400);
    assertEqual((await w.call("GET", "/api/admin/login")).status, 405);
  });

  add("lockout after repeated failures, even with the right password", async () => {
    const w = await world(vectors);
    for (let i = 0; i < MAX_FAILURES; i += 1) await w.call("POST", "/api/admin/login", { body: { user: "rameez", password: "wrong " + i } });
    const locked = await w.signIn();
    assertEqual(locked.status, 429);
    assert(Number(locked.headers.get("retry-after")) > 0, "Retry-After header");
    assertEqual((await w.signIn("rameez", { ip: "9.9.9.9" })).status, 429, "locked by username from another IP too");
    w.time.now += 16 * 60 * 1000;
    assertEqual((await w.signIn()).status, 200, "unlocked after the lock expires");
  });

  add("two-step code: required, checked, and not replayable", async () => {
    const w = await world(vectors);
    const secret = vectors.auth.totp.secret_base32;
    const needed = await w.call("POST", "/api/admin/login", { body: { user: "harsh", password: PASSWORD } });
    assertEqual([needed.status, needed.json.needCode], [401, true]);
    assertEqual((await w.signIn("harsh", { code: "000000" })).status, 401);
    const code = await totpCode(secret, Math.floor(w.time.now / 1000 / 30));
    assertEqual((await w.signIn("harsh", { code })).status, 200);
    assertEqual((await w.signIn("harsh", { code })).status, 401, "same code again is a replay");
    w.time.now += 30000;
    const next = await totpCode(secret, Math.floor(w.time.now / 1000 / 30));
    assertEqual((await w.signIn("harsh", { code: next })).status, 200);
  });

  add("data endpoints need a session", async () => {
    const w = await world(vectors);
    assertEqual((await w.call("GET", "/api/admin/data")).status, 401);
    assertEqual((await w.call("PUT", "/api/admin/data", { body: { data: {}, sha: "x" } })).status, 401);
    assertEqual((await w.call("GET", "/api/admin/visitors")).status, 401);
    const forged = await w.call("GET", "/api/admin/data", { cookie: COOKIE_NAME + "=abc.def" });
    assertEqual(forged.status, 401);
  });

  add("a signed cookie for a removed user is refused", async () => {
    const w = await world(vectors);
    const login = await w.signIn("rameez");
    w.env.ADMIN_USERS = JSON.stringify({ harsh: { hash: JSON.parse(w.env.ADMIN_USERS).harsh.hash } });
    assertEqual((await w.call("GET", "/api/admin/data", { cookie: login.cookie })).status, 401);
  });

  add("GET data returns the file, its version and the options", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const r = await w.call("GET", "/api/admin/data", { cookie });
    assertEqual(r.status, 200);
    assertEqual([r.json.data.brands[0].slug, r.json.sha, r.json.options.chatTypes], ["alpha", "sha1", ["chat", "form", "none"]]);
    assert(!r.text.includes(TOKEN), "GitHub token must never reach the browser");
  });

  add("PUT saves a valid change to GitHub with a clear commit", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const loaded = (await w.call("GET", "/api/admin/data", { cookie })).json;
    const data = clone(loaded.data);
    data.brands[0].phoneNote = "Weekdays only.";
    data.categories.retail.intro = "A new intro.";
    const r = await w.call("PUT", "/api/admin/data", { cookie, body: { data, sha: loaded.sha, message: "Edit Alpha\nnote" } });
    assertEqual(r.status, 200, r.text);
    assertEqual([r.json.sha, r.json.commit.sha, r.json.data.categories.retail.updated], ["sha4", "c0ffee", "2026-12-17"]);
    const saved = JSON.parse(w.github.state.text);
    assertEqual([saved.brands[0].phoneNote, saved.categories.retail.updated], ["Weekdays only.", "2026-12-17"]);
    assert(w.github.state.text.endsWith("}\n"), "file keeps its trailing newline");
    const put = JSON.parse(w.github.state.requests.at(-1).init.body);
    assertEqual(put.message, "Edit Alpha note (by rameez)");
    assert(!w.github.state.requests.some((q) => q.url.includes(TOKEN) || String(q.init.body || "").includes(TOKEN)), "token only in the Authorization header");
  });

  add("PUT with an unchanged file writes nothing", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const loaded = (await w.call("GET", "/api/admin/data", { cookie })).json;
    const before = w.github.state.requests.length;
    const r = await w.call("PUT", "/api/admin/data", { cookie, body: { data: loaded.data, sha: loaded.sha } });
    assertEqual([r.status, r.json.unchanged], [200, true]);
    assertEqual(w.github.state.requests.length, before + 1, "only the read, no write");
  });

  add("PUT refuses invalid data and leaves GitHub untouched", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const loaded = (await w.call("GET", "/api/admin/data", { cookie })).json;
    const data = clone(loaded.data);
    data.brands[0].phone = "call us";
    data.brands[0].chatUrl = "http://insecure.example";
    const r = await w.call("PUT", "/api/admin/data", { cookie, body: { data, sha: loaded.sha } });
    assertEqual(r.status, 422);
    assertEqual(r.json.errors.map((e) => e.path).sort(), ["brands[alpha].chatUrl", "brands[alpha].phone"]);
    assertEqual(w.github.state.text, serialize(vectors.base));
  });

  add("PUT allows tomorrow's date for people ahead of UTC, not later", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const loaded = (await w.call("GET", "/api/admin/data", { cookie })).json;
    const ok = clone(loaded.data); ok.brands[0].verifiedDate = "2026-12-18"; ok.brands[0].phone = "1-800-555-0199";
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body: { data: ok, sha: loaded.sha } })).status, 200);
    const w2 = await world(vectors);
    const login2 = await w2.signIn();
    const loaded2 = (await w2.call("GET", "/api/admin/data", { cookie: login2.cookie })).json;
    const bad = clone(loaded2.data); bad.brands[0].verifiedDate = "2026-12-19";
    assertEqual((await w2.call("PUT", "/api/admin/data", { cookie: login2.cookie, body: { data: bad, sha: loaded2.sha } })).status, 422);
  });

  add("PUT with a stale version is a conflict", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const loaded = (await w.call("GET", "/api/admin/data", { cookie })).json;
    w.github.state.sha = "sha-from-someone-else";
    const data = clone(loaded.data); data.brands[0].phoneNote = "x";
    const r = await w.call("PUT", "/api/admin/data", { cookie, body: { data, sha: loaded.sha } });
    assertEqual([r.status, r.json.conflict], [409, true]);
  });

  add("PUT is protected against cross-site and malformed requests", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const body = { data: vectors.base, sha: "sha1" };
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body, csrf: false })).status, 403);
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body, origin: "https://evil.example" })).status, 403);
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body: "plain", contentType: "text/plain" })).status, 415);
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body: { data: "nope", sha: "sha1" } })).status, 400);
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body: { data: vectors.base } })).status, 400);
    assertEqual((await w.call("PUT", "/api/admin/data", { cookie, body: "x".repeat(1_600_000), contentType: "application/json" })).status, 413);
    assertEqual((await w.call("DELETE", "/api/admin/data", { cookie })).status, 405);
  });

  add("GitHub failures give safe messages", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    w.github.state.failWith = null;
    const failing = createApp({ env: w.env, fetch: async () => new Response("{}", { status: 401 }), now: () => NOW, getKv: () => w.kv, passwordOptions: { minIterations: 1 }, Response: FakeResponse });
    const r = await failing(new FakeRequest(HOST + "/api/admin/data", { headers: { Cookie: cookie } }), { ip: "1.1.1.1" });
    assertEqual(r.status, 502);
    const text = await r.text();
    assert(text.includes("refused the access token") && !text.includes(TOKEN), text);
  });

  add("logout clears the cookie", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    const r = await w.call("POST", "/api/admin/logout", { cookie, body: {} });
    assert(r.headers.get("set-cookie").includes("Max-Age=0"));
    assertEqual((await w.call("POST", "/api/admin/logout", { cookie, body: {}, csrf: false })).status, 403);
  });

  add("hit: counts a page view and shows it to a signed-in admin", async () => {
    const w = await world(vectors);
    const hit = (body, extra = {}) => w.call("POST", "/api/hit", Object.assign({ body: JSON.stringify(body), contentType: "text/plain", csrf: false, headers: { "User-Agent": LAPTOP } }, extra));
    assertEqual((await hit({ p: "/brand/ups/", r: "https://www.google.com/" })).status, 204);
    assertEqual((await hit({ p: "/", r: "" }, { ip: "2.2.2.2" })).status, 204);
    const { cookie } = await w.signIn();
    const stats = (await w.call("GET", "/api/admin/visitors?days=7", { cookie })).json;
    assertEqual([stats.today.views, stats.today.uniques, stats.series.length], [2, 2, 7]);
    assertEqual(stats.referrers.map((x) => x.name).sort(), ["direct", "google.com"]);
    assertEqual(stats.countries[0], { name: "US", count: 2 });
  });

  add("hit: honours Do Not Track and Global Privacy Control, ignores other sites and junk", async () => {
    const w = await world(vectors);
    const send = (extra, body = { p: "/brand/ups/" }) => w.call("POST", "/api/hit", Object.assign({ body: JSON.stringify(body), contentType: "text/plain", csrf: false, headers: { "User-Agent": LAPTOP } }, extra));
    assertEqual((await send({ headers: { "User-Agent": LAPTOP, DNT: "1" } })).status, 204);
    assertEqual((await send({ headers: { "User-Agent": LAPTOP, "Sec-GPC": "1" } })).status, 204);
    assertEqual((await send({ origin: "https://evil.example" })).status, 204);
    assertEqual((await send({}, { p: "/admin/" })).status, 204);
    assertEqual((await send({ body: "not json" })).status, 204);
    assertEqual((await send({ body: "x".repeat(5000) })).status, 204);
    assertEqual((await w.call("GET", "/api/hit")).status, 405);
    assertEqual(w.kv.size(), 0, "nothing should have been stored");
  });

  add("hit: bots are counted separately", async () => {
    const w = await world(vectors);
    await w.call("POST", "/api/hit", { body: JSON.stringify({ p: "/" }), contentType: "text/plain", csrf: false, headers: { "User-Agent": "Googlebot/2.1" } });
    const { cookie } = await w.signIn();
    const stats = (await w.call("GET", "/api/admin/visitors", { cookie })).json;
    assertEqual([stats.today.views, stats.today.bots], [0, 1]);
  });

  add("live: needs login and returns the last 30 minutes", async () => {
    const w = await world(vectors);
    assertEqual((await w.call("GET", "/api/admin/live")).status, 401);
    await w.call("POST", "/api/hit", { body: JSON.stringify({ p: "/brand/ups/", r: "" }), contentType: "text/plain", csrf: false, headers: { "User-Agent": LAPTOP } });
    const { cookie } = await w.signIn();
    const live = (await w.call("GET", "/api/admin/live", { cookie })).json;
    assertEqual([live.series.length, live.total, live.pages[0].name], [30, 1, "/brand/ups/"]);
  });

  add("visitors: the number of days is clamped", async () => {
    const w = await world(vectors);
    const { cookie } = await w.signIn();
    assertEqual((await w.call("GET", "/api/admin/visitors?days=9999", { cookie })).json.series.length, 90);
    assertEqual((await w.call("GET", "/api/admin/visitors?days=0", { cookie })).json.series.length, 30);
    assertEqual((await w.call("GET", "/api/admin/visitors?days=abc", { cookie })).json.series.length, 30);
  });

  return list;
}
