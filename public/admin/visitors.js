import { api } from "./api.js";
import { el } from "./dom.js";

const SVG = "http://www.w3.org/2000/svg";
const PERIODS = [7, 30, 90];
const NO_COUNT_KEY = "aicrazed-no-count";
const LIVE_REFRESH_MS = 15000;

function svg(tag, attrs, ...children) {
  const node = document.createElementNS(SVG, tag);
  Object.entries(attrs || {}).forEach(([key, value]) => node.setAttribute(key, String(value)));
  children.forEach((child) => node.append(child));
  return node;
}

function chart(series) {
  const width = 900;
  const height = 180;
  const top = 12;
  const bottom = 22;
  const max = Math.max(1, ...series.map((d) => d.views));
  const slot = width / series.length;
  const plot = height - top - bottom;
  const bars = series.map((d, i) => {
    const barHeight = Math.round((d.views / max) * plot);
    return svg("rect", { x: i * slot + slot * 0.15, y: top + plot - barHeight, width: slot * 0.7, height: Math.max(barHeight, d.views ? 1 : 0), class: "bar" },
      svg("title", {}, document.createTextNode(`${d.day}: ${d.views} views, ${d.uniques} visitors`)));
  });
  const label = (text, x, anchor) => { const t = svg("text", { x, y: height - 6, class: "axis", "text-anchor": anchor }); t.textContent = text; return t; };
  return svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": "Page views per day", class: "chart" },
    svg("line", { x1: 0, x2: width, y1: top + plot, y2: top + plot, class: "baseline" }),
    ...bars, label(series[0].day, 0, "start"), label(series[series.length - 1].day, width, "end"));
}

function liveChart(series) {
  const width = 900;
  const height = 90;
  const max = Math.max(1, ...series.map((m) => m.views));
  const slot = width / series.length;
  const bars = series.map((m, i) => {
    const barHeight = Math.round((m.views / max) * (height - 6));
    return svg("rect", { x: i * slot + slot * 0.12, y: height - barHeight, width: slot * 0.76, height: Math.max(barHeight, m.views ? 1 : 0), class: "bar" },
      svg("title", {}, document.createTextNode(`${m.minute.slice(11)} UTC: ${m.views} views`)));
  });
  return svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": "Page views per minute, last 30 minutes", class: "chart chart--live" },
    svg("line", { x1: 0, x2: width, y1: height, y2: height, class: "baseline" }), ...bars);
}

function livePanel(ctx) {
  const panel = el("section", { class: "live" }, el("p", { class: "field__help" }, "Loading live activity…"));
  let timer = null;
  const refresh = async (force) => {
    if (!panel.isConnected && !force) { clearInterval(timer); return; }
    if (document.hidden && !force) return;
    const result = await api("GET", "/api/admin/live");
    if (result.status === 401) { clearInterval(timer); ctx.sessionEnded(); return; }
    if (!result.ok) { panel.replaceChildren(el("p", { class: "msg msg--error" }, result.json.error || "Could not load live activity.")); return; }
    const live = result.json;
    const pages = live.pages5.length ? live.pages5 : live.pages;
    panel.replaceChildren(
      el("div", { class: "head" },
        el("h2", {}, el("span", { class: "live__dot", "aria-hidden": "true" }), "Live"),
        el("span", { class: "field__help" }, "Updates every 15 seconds while this tab is open")),
      el("div", { class: "stats stats--two" },
        el("div", { class: "stat" }, el("span", { class: "stat__label" }, "Last 5 minutes"), el("span", { class: "stat__value" }, String(live.last5)), el("span", { class: "stat__sub" }, "page views")),
        el("div", { class: "stat" }, el("span", { class: "stat__label" }, "Last 30 minutes"), el("span", { class: "stat__value" }, String(live.total)), el("span", { class: "stat__sub" }, "page views"))),
      liveChart(live.series),
      table(live.pages5.length ? "Being read right now (last 5 minutes)" : "Most read in the last 30 minutes", pages, (name) => el("a", { href: name, target: "_blank", rel: "noopener" }, name)));
  };
  refresh(true);
  timer = setInterval(() => refresh(false), LIVE_REFRESH_MS);
  return panel;
}

function regionName(code) {
  if (code === "??") return "Unknown";
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) + " (" + code + ")"; } catch (error) { return code; }
}

function table(title, rows, format) {
  return el("section", { class: "stat-table" }, el("h2", {}, title),
    rows.length ? el("table", {}, el("tbody", {}, rows.map((r) => el("tr", {}, el("td", {}, format ? format(r.name) : r.name), el("td", { class: "num" }, String(r.count))))))
      : el("p", { class: "field__help" }, "Nothing yet."));
}

const card = (label, totals) => el("div", { class: "stat" }, el("span", { class: "stat__label" }, label),
  el("span", { class: "stat__value" }, String(totals.views)), el("span", { class: "stat__sub" }, `views · ${totals.uniques} visitors`));

export function visitorsView(ctx) {
  const live = livePanel(ctx);
  const history = el("div", {}, el("p", { class: "field__help" }, "Loading…"));
  const root = el("section", { class: "form form--wide" }, el("h1", {}, "Visitors"), live, history);
  const load = async (days) => {
    const result = await api("GET", "/api/admin/visitors?days=" + days);
    if (result.status === 401) { ctx.sessionEnded(); return; }
    if (!result.ok) { history.replaceChildren(el("p", { class: "msg msg--error" }, result.json.error || "Could not load visitors.")); return; }
    const s = result.json;
    const skip = el("input", { type: "checkbox", checked: localStorage.getItem(NO_COUNT_KEY) === "1", onchange: (e) => {
      try { e.target.checked ? localStorage.setItem(NO_COUNT_KEY, "1") : localStorage.removeItem(NO_COUNT_KEY); } catch (error) { /* storage blocked */ }
    } });
    history.replaceChildren(
      el("div", { class: "head" }, el("h2", {}, "History"),
        el("div", { class: "inline" }, PERIODS.map((n) => el("button", { type: "button", class: "small" + (n === days ? " is-on" : ""), onclick: () => load(n) }, n + " days")))),
      el("div", { class: "stats" }, card("Today", s.today), card("Last 7 days", s.last7), card("Last " + days + " days", s.total)),
      el("p", { class: "field__help" }, `Search-engine and other bots seen: ${s.total.bots} in this period (not included above).`),
      chart(s.series),
      el("div", { class: "tables" },
        table("Top pages", s.pages, (name) => el("a", { href: name, target: "_blank", rel: "noopener" }, name)),
        table("Where they came from", s.referrers),
        table("Countries", s.countries, regionName),
        table("Devices", s.devices)),
      el("label", { class: "check" }, skip, "Do not count my own visits in this browser"),
      el("p", { class: "field__help" }, "Counts come from the site's own counter: no cookies, no IP addresses stored, and people who turn on Do Not Track or block scripts are not counted. Totals are approximate."));
  };
  load(30);
  return root;
}
