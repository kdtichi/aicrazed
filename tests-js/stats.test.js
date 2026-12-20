import { assert, assertEqual } from "./harness.js";
import { applyHit, classifyAgent, cleanPath, cleanReferrer, dayOf, emptyDay, minuteOf, readLive, readStats, recordHit, LIVE_KEEP_MINUTES, DIMENSION_LIMITS, OTHER } from "../netlify/lib/stats.js";
import { memoryKv } from "../netlify/lib/kv.js";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const DAY = 86400000;
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
const LAPTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const deps = (kv, nowMs = NOW) => ({ kv, nowMs, secret: "s".repeat(40), ownHost: "aicrazed.com" });
const hit = (extra = {}) => Object.assign({ path: "/brand/ups/", referrer: "https://www.google.com/search?q=ups", ip: "1.2.3.4", userAgent: LAPTOP, country: "US" }, extra);

export async function tests() {
  const list = [];
  const add = (name, fn) => list.push({ name, fn });

  add("paths are cleaned and restricted", () => {
    assertEqual(cleanPath("/brand/ups/"), "/brand/ups/");
    assertEqual(cleanPath("/brand/ups"), "/brand/ups/");
    assertEqual(cleanPath("/brand/ups/?utm=1#x"), "/brand/ups/");
    assertEqual(cleanPath("/index.html"), "/");
    assertEqual(cleanPath("/"), "/");
    assertEqual(cleanPath("/sitemap.xml"), "/sitemap.xml");
    for (const bad of ["", "brand/ups", "/admin/", "/admin", "/api/hit", "/<script>", "/a b", "/" + "a".repeat(250), null, 5]) assertEqual(cleanPath(bad), null, String(bad));
  });

  add("referrers keep only the site name", () => {
    assertEqual(cleanReferrer("https://www.google.com/search?q=secret", "aicrazed.com"), "google.com");
    assertEqual(cleanReferrer("https://aicrazed.com/about/", "aicrazed.com"), "direct");
    assertEqual(cleanReferrer("https://www.aicrazed.com/", "aicrazed.com"), "direct");
    assertEqual(cleanReferrer("", "aicrazed.com"), "direct");
    assertEqual(cleanReferrer("android-app://com.google", "aicrazed.com"), "direct");
    assertEqual(cleanReferrer("not a url", "aicrazed.com"), "direct");
  });

  add("agents: bots, phones, computers", () => {
    assertEqual(classifyAgent("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), "bot");
    assertEqual(classifyAgent(""), "bot");
    assertEqual(classifyAgent(undefined), "bot");
    assertEqual(classifyAgent(PHONE), "mobile");
    assertEqual(classifyAgent(LAPTOP), "desktop");
  });

  add("applyHit is pure and counts a person", () => {
    const doc = emptyDay("2026-12-17");
    const next = applyHit(doc, { path: "/", device: "mobile", unique: true, referrer: "direct", country: "US" });
    assertEqual(doc, emptyDay("2026-12-17"));
    assertEqual([next.views, next.uniques, next.devices.mobile, next.pages["/"], next.refs.direct, next.countries.US], [1, 1, 1, 1, 1, 1]);
  });

  add("bots are counted apart from people", () => {
    const next = applyHit(emptyDay("d"), { path: "/", device: "bot", unique: false, referrer: "direct", country: "US" });
    assertEqual([next.views, next.bots, Object.keys(next.pages).length], [0, 1, 0]);
  });

  add("dimension caps send extras to (other)", () => {
    let doc = emptyDay("d");
    for (let i = 0; i < DIMENSION_LIMITS.pages + 5; i += 1) doc = applyHit(doc, { path: "/p" + i + "/", device: "desktop", unique: false, referrer: "direct", country: "US" });
    assertEqual(Object.keys(doc.pages).length, DIMENSION_LIMITS.pages + 1);
    assertEqual(doc.pages[OTHER], 5);
  });

  add("recording stores counters and one anonymous marker, never the IP", async () => {
    const kv = memoryKv();
    assertEqual((await recordHit(deps(kv), hit())).recorded, true);
    assertEqual((await recordHit(deps(kv), hit())).recorded, true);
    const doc = (await kv.get("d/2026-12-17")).value;
    assertEqual([doc.views, doc.uniques], [2, 1]);
    const everything = JSON.stringify([...await kv.list("")]) + JSON.stringify(doc);
    assert(!everything.includes("1.2.3.4"), "IP address must not be stored");
    assert(!everything.includes("Macintosh"), "user agent must not be stored");
    assertEqual((await kv.list("u/")).length, 1);
  });

  add("a different visitor is a new unique", async () => {
    const kv = memoryKv();
    await recordHit(deps(kv), hit());
    await recordHit(deps(kv), hit({ ip: "5.6.7.8" }));
    assertEqual((await kv.get("d/2026-12-17")).value.uniques, 2);
  });

  add("ignored paths and bots do not create people", async () => {
    const kv = memoryKv();
    assertEqual((await recordHit(deps(kv), hit({ path: "/admin/" }))).reason, "path");
    await recordHit(deps(kv), hit({ userAgent: "Googlebot/2.1" }));
    const doc = (await kv.get("d/2026-12-17")).value;
    assertEqual([doc.views, doc.bots], [0, 1]);
    assertEqual((await kv.list("u/")).length, 0);
  });

  add("old unique markers are deleted when a new day starts", async () => {
    const kv = memoryKv();
    await recordHit(deps(kv, NOW), hit());
    await recordHit(deps(kv, NOW + DAY), hit());
    const markers = await kv.list("u/");
    assertEqual(markers.length, 1);
    assert(markers[0].startsWith("u/2026-12-18/"), markers[0]);
  });

  add("concurrent hits are not lost", async () => {
    const kv = memoryKv();
    await Promise.all(Array.from({ length: 12 }, (_, i) => recordHit(deps(kv), hit({ ip: "9.9.9." + i }))));
    const doc = (await kv.get("d/2026-12-17")).value;
    assertEqual([doc.views, doc.uniques], [12, 12]);
  });

  add("invalid country becomes ??", async () => {
    const kv = memoryKv();
    await recordHit(deps(kv), hit({ country: "usa<script>" }));
    assertEqual((await kv.get("d/2026-12-17")).value.countries, { "??": 1 });
  });

  add("readStats builds a series, totals and top lists", async () => {
    const kv = memoryKv();
    await recordHit(deps(kv, NOW - 2 * DAY), hit({ path: "/" }));
    await recordHit(deps(kv, NOW - DAY), hit({ path: "/brand/ups/", userAgent: PHONE, ip: "2.2.2.2", referrer: "" }));
    await recordHit(deps(kv, NOW), hit());
    await recordHit(deps(kv, NOW), hit({ ip: "3.3.3.3", country: "IN" }));
    const stats = await readStats(kv, NOW, 5);
    assertEqual(stats.series.length, 5);
    assertEqual(stats.series.map((d) => d.day), ["2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]);
    assertEqual(stats.series.map((d) => d.views), [0, 0, 1, 1, 2]);
    assertEqual([stats.today.views, stats.today.uniques, stats.last7.views, stats.total.views], [2, 2, 4, 4]);
    assertEqual(stats.pages[0], { name: "/brand/ups/", count: 3 });
    assertEqual(stats.referrers[0], { name: "google.com", count: 3 });
    assertEqual(stats.countries.map((c) => c.name).sort(), ["IN", "US"]);
    assertEqual(stats.devices.find((d) => d.name === "mobile").count, 1);
  });

  add("live view counts the last minutes, humans only, with no identifiers", async () => {
    const kv = memoryKv();
    const MIN = 60000;
    await recordHit(deps(kv, NOW - 40 * MIN), hit({ path: "/old/" }));
    await recordHit(deps(kv, NOW - 3 * MIN), hit({ path: "/brand/ups/" }));
    await recordHit(deps(kv, NOW - 3 * MIN), hit({ path: "/brand/ups/", ip: "5.5.5.5" }));
    await recordHit(deps(kv, NOW), hit({ path: "/" }));
    await recordHit(deps(kv, NOW), hit({ userAgent: "Googlebot/2.1" }));
    const live = await readLive(kv, NOW, 30);
    assertEqual(live.series.length, 30);
    assertEqual(live.total, 3);
    assertEqual(live.last5, 3);
    assertEqual(live.pages[0], { name: "/brand/ups/", count: 2 });
    assertEqual(live.series[29].views, 1);
    assert(!JSON.stringify(live).includes("/old/"), "visits older than the window are excluded");
    const stored = JSON.stringify(await kv.get("m/" + minuteOf(NOW)));
    assert(!stored.includes("1.2.3.4") && !stored.includes("Macintosh"), "no IP or user agent in live data");
  });

  add("live minute counters are deleted after an hour", async () => {
    const kv = memoryKv();
    await recordHit(deps(kv, NOW), hit());
    assert((await kv.get("m/" + minuteOf(NOW))) !== null);
    await recordHit(deps(kv, NOW + (LIVE_KEEP_MINUTES + 5) * 60000), hit({ ip: "7.7.7.7" }));
    assertEqual(await kv.get("m/" + minuteOf(NOW)), null);
  });

  add("a failing live counter never loses the daily count", async () => {
    const kv = memoryKv();
    const broken = Object.assign({}, kv, { get: async (key) => { if (key.startsWith("m/")) throw new Error("boom"); return kv.get(key); } });
    assertEqual((await recordHit(deps(broken), hit())).recorded, true);
    assertEqual((await kv.get("d/2026-12-17")).value.views, 1);
  });

  add("dayOf uses UTC", () => assertEqual(dayOf(Date.UTC(2026, 11, 17, 23, 59, 59)), "2026-12-17"));

  return list;
}
