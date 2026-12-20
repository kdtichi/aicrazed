import { api } from "./api.js";
import { brandsView } from "./brands.js";
import { cleanForSave, clone, el, setIn, slugify, tomorrowUtc } from "./dom.js";
import { categoriesView, homeGridView, settingsView } from "./settings.js";
import { changeWarnings, defaultCommitMessage, summarize, validate } from "./validate.js";
import { visitorsView } from "./visitors.js";

const TABS = [["brands", "Brands"], ["home", "Home grid"], ["categories", "Categories"], ["settings", "Settings"], ["visitors", "Visitors"]];
const root = document.getElementById("app");

let state = {
  phase: "loading", user: null, tab: "brands", data: null, savedData: null, savedJson: "", sha: "", options: {},
  brandIndex: 0, categoryKey: null, filter: "", report: { errors: [], warnings: [] }, busy: false, loginMessage: "", needCode: false,
};
const setState = (patch) => { state = Object.assign({}, state, patch); };
const isDirty = () => state.data !== null && JSON.stringify(cleanForSave(state.data)) !== state.savedJson;

// ---------- notices and dialogs ----------
function notice(text, kind) {
  const box = document.getElementById("notice");
  box.textContent = text;
  box.className = "notice notice--" + (kind || "info");
  box.hidden = false;
  clearTimeout(notice.timer);
  if (kind !== "error") notice.timer = setTimeout(() => { box.hidden = true; }, 9000);
}

function dialog(title, ...content) {
  const box = document.getElementById("dialog");
  box.replaceChildren(el("form", { method: "dialog", class: "dialog" }, el("h2", {}, title), content));
  box.showModal();
  return box;
}

// ---------- validation ----------
function recompute() {
  const current = cleanForSave(state.data);
  const report = validate(current, tomorrowUtc());
  setState({ report: { errors: report.errors, warnings: report.warnings.concat(changeWarnings(state.savedData, current)) } });
}

function prefix() {
  const { tab, data, brandIndex, categoryKey } = state;
  if (tab === "brands" && data.brands[brandIndex]) return "brands[" + data.brands[brandIndex].slug + "].";
  if (tab === "categories") return "categories[" + (categoryKey || Object.keys(data.categories)[0]) + "].";
  if (tab === "settings" || tab === "home") return "site.";
  return null;
}

const statusOf = (slug) => {
  const base = "brands[" + slug + "]";
  const hit = (list) => list.some((i) => i.path.startsWith(base));
  return hit(state.report.errors) ? "error" : hit(state.report.warnings) ? "warning" : "";
};

function describe(item, level) {
  const match = /\[(\d+)\]\.(issue|solution)$/.exec(item.path);
  if (!match) return item.message;
  const label = "Problem " + (Number(match[1]) + 1) + ": ";
  if (level === "error") return label + (match[2] === "solution" ? "add ' :: ' and then what to do." : "write the problem before ' :: '.");
  return label + item.message;
}

function applyIssues() {
  const base = prefix();
  if (base === null) return;
  document.querySelectorAll("[data-field]").forEach((wrapper) => {
    const path = base + wrapper.getAttribute("data-field");
    const collect = wrapper.hasAttribute("data-collect");
    const matches = (list) => list.filter((i) => (collect ? i.path === path || i.path.startsWith(path + "[") : i.path === path));
    const errors = matches(state.report.errors);
    const warnings = matches(state.report.warnings);
    const box = wrapper.querySelector(":scope > .field__msg");
    if (!box) return;
    box.replaceChildren(...errors.map((i) => el("span", { class: "msg msg--error" }, describe(i, "error"))),
      ...warnings.map((i) => el("span", { class: "msg msg--warning" }, describe(i, "warning"))));
    wrapper.classList.toggle("is-error", errors.length > 0);
    wrapper.classList.toggle("is-warning", errors.length === 0 && warnings.length > 0);
  });
}

function refreshDots() {
  document.querySelectorAll(".row[data-slug]").forEach((row) => {
    const dot = row.querySelector(".row__dot");
    if (dot) dot.className = "row__dot row__dot--" + (statusOf(row.getAttribute("data-slug")) || "none");
  });
}

function renderChrome() {
  const errors = state.report.errors.length;
  const dirty = isDirty();
  const pill = document.getElementById("pill");
  if (!pill) return;
  pill.textContent = errors ? errors + " error" + (errors > 1 ? "s" : "") + " to fix" : dirty ? "Unsaved changes" : "All saved";
  pill.className = "pill " + (errors ? "pill--error" : dirty ? "pill--dirty" : "pill--ok");
  document.getElementById("save-all").disabled = !dirty || state.busy;
}

// ---------- actions the views use ----------
const ctx = {
  get: () => state,
  edit(path, value) {
    setState({ data: setIn(state.data, path, value) });
    recompute();
    renderChrome();
    applyIssues();
    refreshDots();
  },
  go(patch) { setState(patch); render(); },
  render: () => render(),
  applyIssues,
  statusOf,
  setFilter: (value) => setState({ filter: value }),
  toggleFeatured(slug, on) {
    const kept = (state.data.site.featuredBrands || []).filter((s) => s !== slug);
    ctx.edit(["site", "featuredBrands"], on ? kept.concat([slug]) : kept);
  },
  save: () => openSave(),
  deleteBrand: (index) => confirmDelete(index),
  sessionEnded() { setState({ phase: "login", loginMessage: "Your session ended. Sign in again to continue." }); render(); },
};

function openNewBrand() {
  const name = el("input", { type: "text", id: "nb-name" });
  const slug = el("input", { type: "text", id: "nb-slug" });
  const category = el("select", { id: "nb-cat" }, Object.entries(state.data.categories).map(([k, c]) => el("option", { value: k }, c.label)));
  let touched = false;
  slug.addEventListener("input", () => { touched = true; });
  name.addEventListener("input", () => { if (!touched) slug.value = slugify(name.value); });
  const box = dialog("New brand",
    el("p", { class: "field__help" }, "Add a company only after you have found its phone number, help page and hours on its own official website."),
    el("div", { class: "field" }, el("label", { for: "nb-name" }, "Name"), name),
    el("div", { class: "field" }, el("label", { for: "nb-slug" }, "Slug (URL)"), slug),
    el("div", { class: "field" }, el("label", { for: "nb-cat" }, "Category"), category),
    el("div", { class: "actions" },
      el("button", { type: "submit", class: "outline", value: "cancel" }, "Cancel"),
      el("button", { type: "button", class: "primary", onclick: () => {
        const brand = {
          _new: true, slug: slug.value.trim(), name: name.value.trim(), category: category.value,
          aliases: [name.value.trim() + " customer service", name.value.trim() + " phone number"],
          phone: null, phoneNote: "", phoneAltNote: "", chatType: "form", chatUrl: "", chatLabel: "",
          hours: { mode: "unspecified", text: "" }, verifiedDate: "", sourceUrl: "", sourceLabel: "",
          commonIssues: Array.from({ length: 5 }, () => ({ issue: "", solution: "" })),
          avgWaitTime: "", bestTimeToCall: "", scamWarningNote: "",
        };
        setState({ data: Object.assign({}, state.data, { brands: state.data.brands.concat([brand]) }), tab: "brands", brandIndex: state.data.brands.length });
        recompute();
        box.close();
        render();
      } }, "Create")));
  name.focus();
}

function confirmDelete(index) {
  const brand = state.data.brands[index];
  const box = dialog("Delete " + (brand.name || "this brand") + "?",
    el("p", {}, "Its page will disappear from the site, its address will show 'not found', and it leaves the home page and search. Nothing changes on the live site until you save and publish."),
    el("div", { class: "actions" },
      el("button", { type: "submit", class: "outline", value: "cancel" }, "Keep it"),
      el("button", { type: "button", class: "primary", onclick: () => {
        const site = Object.assign({}, state.data.site, { featuredBrands: (state.data.site.featuredBrands || []).filter((s) => s !== brand.slug) });
        setState({ data: Object.assign({}, state.data, { site, brands: state.data.brands.filter((_, n) => n !== index) }), brandIndex: 0 });
        recompute();
        box.close();
        render();
      } }, "Delete brand")));
}

function openSave() {
  if (!isDirty()) { notice("There is nothing new to publish.", "info"); return; }
  if (state.report.errors.length) { notice("Fix the errors first: " + state.report.errors[0].message, "error"); return; }
  const current = cleanForSave(state.data);
  const summary = summarize(state.savedData, current);
  const message = el("textarea", { rows: "2", id: "msg" });
  message.value = defaultCommitMessage(summary);
  const publish = el("button", { type: "button", class: "primary" }, "Publish to live site");
  const list = (title, items) => items.length ? [el("h3", {}, title), el("ul", {}, items.map((i) => el("li", {}, i)))] : [];
  const box = dialog("Publish to the live site?",
    el("p", { class: "field__help" }, "This saves your changes to GitHub, and the live site updates about a minute or two later."),
    list("Brands changed", summary.brandsChanged), list("Brands added", summary.brandsAdded), list("Brands removed", summary.brandsRemoved),
    list("Categories", summary.categoriesAdded.concat(summary.categoriesChanged)), summary.siteChanged ? list("Site settings", ["edited"]) : [],
    state.report.warnings.length ? el("p", { class: "field__help" }, state.report.warnings.length + " warning(s) are open. They are advice and do not stop publishing.") : null,
    el("div", { class: "field" }, el("label", { for: "msg" }, "Short description of the change"), message),
    el("div", { class: "actions" }, el("button", { type: "submit", class: "outline", value: "cancel" }, "Cancel"), publish));
  publish.addEventListener("click", async () => {
    publish.disabled = true;
    publish.textContent = "Publishing…";
    box.close();
    await doSave(message.value);
  });
}

async function doSave(message) {
  setState({ busy: true });
  renderChrome();
  const result = await api("PUT", "/api/admin/data", { data: cleanForSave(state.data), sha: state.sha, message });
  setState({ busy: false });
  if (result.ok) {
    const saved = result.json;
    setState({ data: saved.data, savedData: clone(saved.data), savedJson: JSON.stringify(saved.data), sha: saved.sha, report: { errors: [], warnings: saved.warnings || [] } });
    notice(saved.unchanged ? "Nothing had changed, so nothing was published." : "Published. The live site updates in about a minute or two (change " + saved.commit.sha.slice(0, 7) + ").", saved.unchanged ? "info" : "ok");
    render();
  } else if (result.status === 401) {
    ctx.sessionEnded();
  } else if (result.status === 422) {
    setState({ report: { errors: result.json.errors, warnings: result.json.warnings || [] } });
    notice("Not published: the server found errors. Please fix them.", "error");
    render();
  } else if (result.status === 409) {
    const box = dialog("The data changed somewhere else",
      el("p", {}, "Someone (or you, from another place) changed the data after you opened this page. Reload to see the latest, then redo your edit. Your unsaved edits will be lost."),
      el("div", { class: "actions" }, el("button", { type: "submit", class: "outline", value: "cancel" }, "Not now"),
        el("button", { type: "button", class: "primary", onclick: async () => { box.close(); await loadData(); } }, "Reload latest")));
  } else {
    notice(result.json.error || "Publishing failed.", "error");
    renderChrome();
  }
}

// ---------- views ----------
function loginView() {
  const user = el("input", { type: "text", id: "lg-user", autocomplete: "username", required: true, autocapitalize: "none", spellcheck: "false" });
  const password = el("input", { type: "password", id: "lg-pass", autocomplete: "current-password", required: true });
  const code = el("input", { type: "text", id: "lg-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", pattern: "[0-9]{6}" });
  const codeField = el("div", { class: "field", hidden: !state.needCode }, el("label", { for: "lg-code" }, "6-digit code"), code);
  const message = el("p", { class: "login__msg", role: "alert" }, state.loginMessage);
  const submit = el("button", { type: "submit", class: "primary" }, "Sign in");
  const form = el("form", { class: "login__card", onsubmit: async (event) => {
    event.preventDefault();
    submit.disabled = true;
    const result = await api("POST", "/api/admin/login", { user: user.value, password: password.value, code: code.value });
    submit.disabled = false;
    if (result.ok) {
      password.value = "";
      setState({ user: result.json.user, loginMessage: "", needCode: false });
      if (state.data) { setState({ phase: "app" }); render(); } else await loadData();
      return;
    }
    if (result.json.needCode) { setState({ needCode: true }); codeField.hidden = false; code.focus(); }
    message.textContent = result.status === 429 ? "Too many attempts. Try again in " + Math.ceil((result.json.retryAfter || 900) / 60) + " minutes." : result.json.error || "Could not sign in.";
  } },
  el("h1", {}, "aicrazed CMS"),
  el("div", { class: "field" }, el("label", { for: "lg-user" }, "Username"), user),
  el("div", { class: "field" }, el("label", { for: "lg-pass" }, "Password"), password),
  codeField, message, submit);
  setTimeout(() => user.focus(), 0);
  return el("main", { class: "login" }, form);
}

function topBar() {
  return el("header", { class: "top" }, el("div", { class: "top__bar" },
    el("div", { class: "top__title" }, "aicrazed", el("br"), "CMS"),
    el("nav", { class: "tabs", "aria-label": "Sections" }, TABS.map(([key, label]) =>
      el("button", { type: "button", class: "tab" + (state.tab === key ? " is-active" : ""), onclick: () => ctx.go({ tab: key }) }, label))),
    el("button", { type: "button", class: "newbrand", onclick: openNewBrand }, "+ New brand"),
    el("span", { id: "pill", class: "pill" }),
    el("button", { type: "button", id: "save-all", class: "small", onclick: openSave }, "Publish"),
    el("a", { class: "viewsite", href: "/", target: "_blank", rel: "noopener" }, "View site →"),
    el("button", { type: "button", class: "signout", onclick: signOut }, "Sign out " + (state.user || ""))));
}

function appView() {
  const views = { brands: brandsView, home: homeGridView, categories: categoriesView, settings: settingsView, visitors: visitorsView };
  return el("div", {}, topBar(), el("main", { class: "page" }, views[state.tab](ctx)));
}

function render() {
  if (state.phase === "login") root.replaceChildren(loginView());
  else if (state.phase === "app") {
    root.replaceChildren(appView());
    renderChrome();
    applyIssues();
  } else root.replaceChildren(el("p", { class: "splash" }, state.loginMessage || "Loading…"));
}

async function signOut() {
  if (isDirty() && !window.confirm("You have unpublished changes. Sign out anyway?")) return;
  await api("POST", "/api/admin/logout", {});
  setState({ phase: "login", user: null, data: null, savedData: null, savedJson: "", loginMessage: "You are signed out." });
  render();
}

async function loadData() {
  const result = await api("GET", "/api/admin/data");
  if (result.status === 401) { ctx.sessionEnded(); return; }
  if (!result.ok) { setState({ phase: "loading", loginMessage: result.json.error || "Could not load the data." }); render(); return; }
  const { data, sha, options } = result.json;
  setState({
    phase: "app", data, sha, options, savedData: clone(data), savedJson: JSON.stringify(cleanForSave(data)),
    brandIndex: 0, categoryKey: Object.keys(data.categories)[0], report: { errors: [], warnings: [] },
  });
  recompute();
  render();
}

async function boot() {
  const session = await api("GET", "/api/admin/session");
  if (session.status === 503) { setState({ loginMessage: "The admin is not set up yet. See docs/admin-setup.md in the project." }); render(); return; }
  if (session.ok && session.json.user) { setState({ user: session.json.user }); await loadData(); return; }
  setState({ phase: "login" });
  render();
}

window.addEventListener("beforeunload", (event) => { if (isDirty()) { event.preventDefault(); event.returnValue = ""; } });
boot();
