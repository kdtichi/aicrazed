// Runs the real admin page against the real server code, with GitHub and storage faked
// in memory, so the whole thing can be tried without Netlify. Never used in production.
import { createApp } from "/netlify/lib/app.js";
import { hashPassword } from "/netlify/lib/auth.js";
import { memoryKv } from "/netlify/lib/kv.js";
import { fakeGithub } from "/tests-js/github.test.js";

class FakeRequest {
  constructor(url, init = {}) { this.url = url; this.method = init.method || "GET"; this.headers = new Headers(init.headers || {}); this._body = init.body === undefined ? "" : init.body; }
  async text() { return this._body; }
}
class FakeResponse {
  constructor(body, init) { this._body = body; this.status = init.status; this.headers = init.headers; }
  async text() { return this._body === null ? "" : this._body; }
}

const real = await (await fetch("/data/brands.json")).text();
const github = fakeGithub({ text: real });
const kv = memoryKv();
const hash = await hashPassword("correct horse battery", { salt: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), iterations: 1000 });
const env = {
  SESSION_SECRET: "s".repeat(40), GITHUB_TOKEN: "ghp_TEST", GITHUB_REPO: "kdtichi/aicrazed",
  ADMIN_USERS: JSON.stringify({ rameez: { hash } }),
};
const app = createApp({ env, fetch: github.doFetch, now: () => Date.now(), getKv: () => kv, passwordOptions: { minIterations: 1 }, Response: FakeResponse });
const jar = { cookie: "" };
const realFetch = window.fetch.bind(window);
window.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("/api/")) return realFetch(url, init);
  const headers = new Headers(init.headers || {});
  if (jar.cookie) headers.set("Cookie", jar.cookie);
  headers.set("Origin", location.origin);
  if (!headers.has("User-Agent")) headers.set("User-Agent", navigator.userAgent);
  headers.set("X-AICrazed-Admin", headers.get("X-AICrazed-Admin") || "1");
  const response = await app(new FakeRequest(location.origin + url, { method: init.method, headers, body: init.body }), { ip: "1.1.1.1", geo: { country: { code: "US" } } });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) jar.cookie = setCookie.includes("Max-Age=0") ? "" : setCookie.split(";")[0];
  const text = await response.text();
  return new Response(text || null, { status: response.status, headers: { "Content-Type": "application/json" } });
};
window.__harness = { github, kv, jar, app };
if (new URLSearchParams(location.search).has("autologin")) {
  await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json", "X-AICrazed-Admin": "1" }, body: JSON.stringify({ user: "rameezs".slice(0, 6), password: "correct horse battery" }) });
}
await import("/admin/app.js");
