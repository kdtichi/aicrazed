(function () {
  "use strict";

  const TOKEN = document.querySelector('meta[name="admin-token"]').content;
  const VALIDATE_DELAY_MS = 350;
  const LABELS = {
    chatTypes: { chat: "Live chat", form: "Contact form or ticket", none: "Help center only (no live contact)" },
    hoursModes: { "247": "Open 24/7", unspecified: "Not published, or varies (write a note)", detailed: "One daily window" },
    hoursDays: { daily: "Every day", weekdays: "Monday to Friday" },
  };

  let state = {
    data: null, savedJson: "", hash: "", options: {}, tab: "brands",
    brandIndex: null, categoryKey: null, filter: "", report: { errors: [], warnings: [] },
    previewPort: null, busy: false,
  };
  let validateTimer = null;
  let uidCounter = 0;

  // ---------- helpers ----------
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === null || value === undefined || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "value" || key === "checked" || key === "disabled") node[key] = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    });
    children.flat().forEach((child) => {
      if (child !== null && child !== undefined && child !== false) node.append(child);
    });
    return node;
  }

  function setIn(obj, path, value) {
    if (path.length === 0) return value;
    const [head, ...rest] = path;
    const copy = Array.isArray(obj) ? obj.slice() : Object.assign({}, obj);
    copy[head] = setIn(obj == null ? undefined : obj[head], rest, value);
    return copy;
  }

  function clean(data) {
    const copy = JSON.parse(JSON.stringify(data));
    copy.brands.forEach((brand) => { delete brand._new; });
    return copy;
  }

  const today = () => new Date().toLocaleDateString("en-CA");
  const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  async function api(method, path, body) {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", "X-Admin-Token": TOKEN },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, payload };
  }

  function notice(text, kind) {
    const box = document.getElementById("notice");
    box.textContent = text;
    box.className = "notice notice--" + (kind || "info");
    box.hidden = false;
    clearTimeout(notice.timer);
    if (kind !== "error") notice.timer = setTimeout(() => { box.hidden = true; }, 7000);
  }

  // ---------- state ----------
  function isDirty() { return JSON.stringify(clean(state.data)) !== state.savedJson; }

  function edit(path, value) {
    state = Object.assign({}, state, { data: setIn(state.data, path, value) });
    renderChrome();
    scheduleValidate();
  }

  function scheduleValidate() {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(async () => {
      const result = await api("POST", "/api/validate", { data: clean(state.data) });
      if (result.ok) {
        state = Object.assign({}, state, { report: result.payload });
        renderChrome();
        applyIssues();
        renderSidebar();
      }
    }, VALIDATE_DELAY_MS);
  }

  // ---------- form building blocks ----------
  function field(label, input, path, help) {
    const id = "f" + (++uidCounter);
    input.id = id;
    return el("div", { class: "field", "data-field": path },
      el("label", { for: id }, label), input,
      help ? el("p", { class: "field__help" }, help) : null,
      el("p", { class: "field__msg", role: "alert" }));
  }

  const textInput = (value, onInput, extra) => el("input", Object.assign({ type: "text", value: value || "", oninput: (e) => onInput(e.target.value) }, extra));
  const textArea = (value, rows, onInput) => el("textarea", { rows: String(rows), value: value || "", oninput: (e) => onInput(e.target.value) });
  const select = (pairs, value, onChange) => el("select", { onchange: (e) => onChange(e.target.value) },
    pairs.map(([val, text]) => el("option", Object.assign({ value: val }, val === value ? { selected: true } : {}), text)));

  function section(title, ...children) {
    return el("fieldset", { class: "card" }, el("legend", {}, title), children);
  }

  // ---------- brand form ----------
  function brandForm(idx) {
    const brand = state.data.brands[idx];
    const set = (key) => (value) => edit(["brands", idx, key], value);
    const categories = Object.entries(state.data.categories).map(([key, cat]) => [key, cat.label]);
    const phoneInput = textInput(brand.phone, set("phone"), { inputmode: "tel", disabled: brand.phone === null });
    const noPhone = el("input", {
      type: "checkbox", checked: brand.phone === null,
      onchange: (e) => {
        phoneInput.disabled = e.target.checked;
        phoneInput.value = "";
        edit(["brands", idx, "phone"], e.target.checked ? null : "");
      },
    });

    const aliases = textArea((brand.aliases || []).join("\n"), 4, (text) =>
      edit(["brands", idx, "aliases"], text.split("\n").map((s) => s.trim()).filter(Boolean)));
    const slugInput = textInput(brand.slug, () => {}, { readonly: !brand._new });
    if (brand._new) slugInput.addEventListener("change", (e) => { edit(["brands", idx, "slug"], e.target.value.trim()); renderSidebar(); });

    const dateInput = el("input", { type: "date", value: brand.verifiedDate || "", oninput: (e) => edit(["brands", idx, "verifiedDate"], e.target.value) });
    const todayButton = el("button", { type: "button", class: "small", onclick: () => { dateInput.value = today(); edit(["brands", idx, "verifiedDate"], today()); } },
      "I rechecked it today");

    return el("div", { class: "form" },
      el("header", { class: "form__head" },
        el("h1", {}, brand.name || "New brand"),
        el("div", { class: "form__links" },
          brand._new ? null : el("a", { href: "https://" + state.data.site.domain + "/brand/" + brand.slug + "/", target: "_blank", rel: "noopener" }, "Live page ↗"),
          brand._new ? null : el("button", { type: "button", class: "link", onclick: () => openPreview("/brand/" + brand.slug + "/") }, "Preview ↗"))),
      section("The company",
        field("Name", textInput(brand.name, (v) => { set("name")(v); }), "name"),
        field("Web address ending (slug)", slugInput, "slug", brand._new ? "Letters, numbers and hyphens. This becomes the page address and cannot be changed later." : "Fixed. Changing it would break the page's address."),
        field("Category", select(categories, brand.category, set("category")), "category"),
        field("Other names people search for (one per line)", aliases, "aliases")),
      section("Phone",
        el("label", { class: "check" }, noPhone, "This company publishes no public phone number"),
        field("Phone number", phoneInput, "phone", "Copy it from the company's own official page. Never guess, or use a number from another site."),
        field("Label, only if it is not the general customer service line", textInput(brand.phoneLineLabel, set("phoneLineLabel")), "phoneLineLabel", "For example: technical support line (website and account issues)."),
        field("Short note under the number", textInput(brand.phoneNote, set("phoneNote")), "phoneNote"),
        field("If there is no phone number: say why", textArea(brand.phoneAltNote, 3, set("phoneAltNote")), "phoneAltNote", "Quote what the company itself says, if it says it.")),
      section("Chat or help page",
        field("Type", select(state.options.chatTypes.map((t) => [t, LABELS.chatTypes[t] || t]), brand.chatType, set("chatType")), "chatType"),
        field("Address (https://…)", textInput(brand.chatUrl, set("chatUrl")), "chatUrl"),
        field("Button text", textInput(brand.chatLabel, set("chatLabel")), "chatLabel")),
      hoursSection(idx),
      section("Where this came from",
        field("Source page address (https://…)", textInput(brand.sourceUrl, set("sourceUrl")), "sourceUrl", "The company's own official page. Not a forum, a review site or an aggregator."),
        field("Source name", textInput(brand.sourceLabel, set("sourceLabel")), "sourceLabel"),
        field("Last checked", el("div", { class: "row" }, dateInput, todayButton), "verifiedDate", "The day you actually checked the company's page. Do not change it just to look fresh.")),
      issuesSection(idx),
      el("details", { class: "card advanced" }, el("summary", {}, "Advanced (leave empty unless you have a sourced figure)"),
        field("Average wait time", textInput(brand.avgWaitTime, set("avgWaitTime")), "avgWaitTime"),
        field("Best time to contact", textInput(brand.bestTimeToCall, set("bestTimeToCall")), "bestTimeToCall"),
        field("Custom scam warning", textArea(brand.scamWarningNote, 3, set("scamWarningNote")), "scamWarningNote")),
      el("div", { class: "danger" },
        el("button", { type: "button", class: "danger__button", onclick: () => confirmDelete(idx) }, "Delete this brand…")));
  }

  function hoursSection(idx) {
    const hours = state.data.brands[idx].hours || { mode: "unspecified", text: "" };
    const setHours = (key) => (value) => edit(["brands", idx, "hours", key], value);
    const defaults = {
      "247": { mode: "247" },
      unspecified: { mode: "unspecified", text: hours.text || "" },
      detailed: { mode: "detailed", tz: "America/New_York", start: "09:00", end: "17:00", days: "weekdays" },
    };
    const holder = section("Support hours",
      field("What is published", select(state.options.hoursModes.map((m) => [m, LABELS.hoursModes[m] || m]), hours.mode, (mode) => {
        edit(["brands", idx, "hours"], defaults[mode]);
        holder.replaceWith(hoursSection(idx));
        applyIssues();
      }), "hours.mode"),
      hours.mode === "unspecified" ? field("Hours, in a sentence", textArea(hours.text, 3, setHours("text")), "hours.text", "Say exactly what the company states. If it does not state hours, say so.") : null,
      hours.mode === "detailed" ? [
        field("Time zone", select(state.options.timezones.map((z) => [z, z]), hours.tz, setHours("tz")), "hours.tz"),
        field("Opens (24-hour, e.g. 09:00)", textInput(hours.start, setHours("start")), "hours.start"),
        field("Closes (24-hour, e.g. 17:00)", textInput(hours.end, setHours("end")), "hours.end"),
        field("Days", select(state.options.hoursDays.map((d) => [d, LABELS.hoursDays[d] || d]), hours.days, setHours("days")), "hours.days"),
      ] : null);
    return holder;
  }

  function issuesSection(idx) {
    const holder = el("fieldset", { class: "card", "data-field": "commonIssues" });
    const issues = state.data.brands[idx].commonIssues || [];
    const replace = (next) => {
      edit(["brands", idx, "commonIssues"], next);
      holder.replaceWith(issuesSection(idx));
      applyIssues();
    };
    holder.append(
      el("legend", {}, "Common issues (" + issues.length + ")"),
      el("p", { class: "field__help" }, "General, safe advice: check X first, then contact them with Y ready. Do not state a company's policy, refund window or procedure unless you have verified it."),
      el("p", { class: "field__msg", role: "alert" }));
    issues.forEach((item, i) => {
      const move = (by) => {
        const next = issues.slice();
        const [moved] = next.splice(i, 1);
        next.splice(i + by, 0, moved);
        replace(next);
      };
      holder.append(el("div", { class: "issue" },
        field("Issue " + (i + 1), textInput(item.issue, (v) => edit(["brands", idx, "commonIssues", i, "issue"], v)), "commonIssues[" + i + "].issue"),
        field("What to do", textArea(item.solution, 3, (v) => edit(["brands", idx, "commonIssues", i, "solution"], v)), "commonIssues[" + i + "].solution"),
        el("div", { class: "row" },
          el("button", { type: "button", class: "small", disabled: i === 0, onclick: () => move(-1) }, "Move up"),
          el("button", { type: "button", class: "small", disabled: i === issues.length - 1, onclick: () => move(1) }, "Move down"),
          el("button", { type: "button", class: "small", onclick: () => replace(issues.filter((_, n) => n !== i)) }, "Remove"))));
    });
    holder.append(el("button", { type: "button", onclick: () => replace(issues.concat([{ issue: "", solution: "" }])) }, "Add an issue"));
    return holder;
  }

  // ---------- category and site forms ----------
  function categoryForm(key) {
    const category = state.data.categories[key];
    const set = (name) => (value) => edit(["categories", key, name], value);
    return el("div", { class: "form" },
      el("header", { class: "form__head" }, el("h1", {}, category.label),
        el("button", { type: "button", class: "link", onclick: () => openPreview("/category/" + key + "/") }, "Preview ↗")),
      section("Category page",
        field("Name", textInput(category.label, set("label")), "label"),
        field("Short name for the menu (optional)", textInput(category.navLabel, set("navLabel")), "navLabel"),
        field("One-line description", textArea(category.description, 2, set("description")), "description"),
        field("Introduction", textArea(category.intro, 10, set("intro")), "intro", "Changing this text updates the page's 'last updated' date automatically when you save.")));
  }

  function siteForm() {
    const site = state.data.site;
    const set = (name) => (value) => edit(["site", name], value);
    const setAddress = (name) => (value) => edit(["site", "address", name], value);
    const featured = new Set(site.featuredBrands || []);
    const toggle = (slug, on) => {
      const kept = (site.featuredBrands || []).filter((s) => s !== slug);
      edit(["site", "featuredBrands"], on ? kept.concat([slug]) : kept);
    };
    return el("div", { class: "form" },
      el("header", { class: "form__head" }, el("h1", {}, "Site settings")),
      section("About the site",
        field("Tagline", textInput(site.tagline, set("tagline")), "tagline"),
        field("Description", textArea(site.description, 3, set("description")), "description"),
        field("Contact email", textInput(site.contactEmail, set("contactEmail")), "contactEmail")),
      section("Address shown on the site",
        ["streetAddress", "addressLocality", "postalCode", "addressCountry"].map((name) =>
          field(name, textInput(site.address[name], setAddress(name)), "address." + name))),
      el("fieldset", { class: "card", "data-field": "featuredBrands" },
        el("legend", {}, "Featured on the home page"),
        el("p", { class: "field__msg", role: "alert" }),
        el("div", { class: "checks" }, state.data.brands.map((brand) =>
          el("label", { class: "check" }, el("input", { type: "checkbox", checked: featured.has(brand.slug), onchange: (e) => toggle(brand.slug, e.target.checked) }), brand.name)))));
  }

  // ---------- checks tab ----------
  function checksView() {
    const all = state.report.errors.map((i) => Object.assign({ level: "error" }, i))
      .concat(state.report.warnings.map((i) => Object.assign({ level: "warning" }, i)));
    const rows = all.map((item) => el("li", { class: "check-item check-item--" + item.level },
      el("span", { class: "tag" }, item.level === "error" ? "Error" : item.kind === "ads-policy" ? "Google Ads" : item.kind === "dates" ? "Dates" : "Warning"),
      el("button", { type: "button", class: "link", onclick: () => goToPath(item.path) }, item.path || "data"),
      el("span", {}, item.message)));
    return el("div", { class: "form" },
      el("header", { class: "form__head" }, el("h1", {}, "Checks")),
      el("p", { class: "field__help" }, "Errors stop you saving. Warnings are advice. The 'Google Ads' items are login, password and account-recovery help, which Google treats as third-party tech support."),
      all.length ? el("ul", { class: "check-list" }, rows) : el("p", {}, "Nothing to report."));
  }

  function goToPath(path) {
    let match = /^brands\[([^\]]*)\]/.exec(path);
    if (match) {
      const index = state.data.brands.findIndex((b) => b.slug === match[1]);
      if (index >= 0) { state = Object.assign({}, state, { tab: "brands", brandIndex: index }); render(); }
      return;
    }
    match = /^categories\[([^\]]*)\]/.exec(path);
    if (match) { state = Object.assign({}, state, { tab: "categories", categoryKey: match[1] }); render(); return; }
    state = Object.assign({}, state, { tab: "site" });
    render();
  }

  // ---------- rendering ----------
  function pathPrefix() {
    if (state.tab === "brands" && state.brandIndex !== null && state.data.brands[state.brandIndex]) return "brands[" + state.data.brands[state.brandIndex].slug + "].";
    if (state.tab === "categories" && state.categoryKey) return "categories[" + state.categoryKey + "].";
    if (state.tab === "site") return "site.";
    return null;
  }

  function applyIssues() {
    const prefix = pathPrefix();
    if (prefix === null) return;
    document.querySelectorAll("[data-field]").forEach((wrapper) => {
      const path = prefix + wrapper.getAttribute("data-field");
      const errors = state.report.errors.filter((i) => i.path === path);
      const warnings = state.report.warnings.filter((i) => i.path === path);
      const box = wrapper.querySelector(":scope > .field__msg");
      if (!box) return;
      box.replaceChildren(...errors.map((i) => el("span", { class: "msg msg--error" }, i.message)),
        ...warnings.map((i) => el("span", { class: "msg msg--warning" }, i.message)));
      wrapper.classList.toggle("is-error", errors.length > 0);
      wrapper.classList.toggle("is-warning", errors.length === 0 && warnings.length > 0);
    });
  }

  function renderChrome() {
    const errors = state.report.errors.length;
    const dirty = isDirty();
    const pill = document.getElementById("state");
    pill.textContent = errors ? errors + " error" + (errors > 1 ? "s" : "") + " to fix" : dirty ? "Unsaved changes" : "All saved";
    pill.className = "pill " + (errors ? "pill--error" : dirty ? "pill--dirty" : "pill--ok");
    document.getElementById("btn-save").disabled = !dirty || errors > 0 || state.busy;
    const checks = document.querySelector('[data-tab="checks"]');
    const count = errors + state.report.warnings.length;
    checks.textContent = count ? "Checks (" + count + ")" : "Checks";
  }

  function brandStatus(slug) {
    const prefix = "brands[" + slug + "]";
    const hit = (list) => list.some((i) => i.path.startsWith(prefix));
    return hit(state.report.errors) ? "error" : hit(state.report.warnings) ? "warning" : "";
  }

  function renderSidebar() {
    const body = document.getElementById("side-body");
    if (state.tab === "brands") {
      const needle = state.filter.trim().toLowerCase();
      const items = state.data.brands.map((brand, index) => ({ brand, index }))
        .filter(({ brand }) => !needle || (brand.name + " " + brand.slug).toLowerCase().includes(needle));
      let list = document.getElementById("brand-list");
      if (!list || body.dataset.mode !== "brands") {
        body.dataset.mode = "brands";
        list = el("ul", { class: "list", id: "brand-list" });
        body.replaceChildren(
          el("input", { type: "search", class: "search", placeholder: "Search brands", "aria-label": "Search brands", value: state.filter, oninput: (e) => { state = Object.assign({}, state, { filter: e.target.value }); renderSidebar(); } }),
          el("button", { type: "button", class: "block", onclick: openNewBrand }, "+ New brand"),
          list);
      }
      list.replaceChildren(...items.map(({ brand, index }) => el("li", {},
        el("button", { type: "button", class: "list__item" + (index === state.brandIndex ? " is-active" : ""), onclick: () => { state = Object.assign({}, state, { brandIndex: index }); render(); } },
          el("span", { class: "dot dot--" + (brandStatus(brand.slug) || "none"), "aria-hidden": "true" }),
          el("span", { class: "list__name" }, brand.name || "(unnamed)"),
          brand._new ? el("span", { class: "tag" }, "new") : null))));
    } else if (state.tab === "categories") {
      body.dataset.mode = "categories";
      body.replaceChildren(el("ul", { class: "list" }, Object.entries(state.data.categories).map(([key, cat]) => el("li", {},
        el("button", { type: "button", class: "list__item" + (key === state.categoryKey ? " is-active" : ""), onclick: () => { state = Object.assign({}, state, { categoryKey: key }); render(); } }, el("span", { class: "list__name" }, cat.label))))));
    } else {
      body.dataset.mode = state.tab;
      body.replaceChildren();
    }
  }

  function renderMain() {
    const main = document.getElementById("main");
    let view;
    if (state.tab === "brands") view = state.brandIndex !== null && state.data.brands[state.brandIndex] ? brandForm(state.brandIndex) : el("p", { class: "empty" }, "Pick a brand on the left, or add a new one.");
    else if (state.tab === "categories") view = state.categoryKey ? categoryForm(state.categoryKey) : el("p", { class: "empty" }, "Pick a category on the left.");
    else if (state.tab === "site") view = siteForm();
    else view = checksView();
    main.replaceChildren(view);
  }

  function render() {
    document.querySelectorAll(".tab").forEach((button) => {
      const active = button.dataset.tab === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
    renderSidebar();
    renderMain();
    renderChrome();
    applyIssues();
  }

  // ---------- dialogs ----------
  function dialog(title, ...content) {
    const box = document.getElementById("dialog");
    box.replaceChildren(el("form", { method: "dialog", class: "dialog" }, el("h2", {}, title), content));
    box.showModal();
    return box;
  }

  function openNewBrand() {
    const name = el("input", { type: "text" });
    const slug = el("input", { type: "text" });
    const category = select(Object.entries(state.data.categories).map(([k, c]) => [k, c.label]), Object.keys(state.data.categories)[0], () => {});
    let slugTouched = false;
    slug.addEventListener("input", () => { slugTouched = true; });
    name.addEventListener("input", () => { if (!slugTouched) slug.value = slugify(name.value); });
    const box = dialog("New brand",
      el("p", { class: "field__help" }, "Add a company only after you have found its phone number, help page and hours on its own official website."),
      el("div", { class: "field" }, el("label", {}, "Name"), name),
      el("div", { class: "field" }, el("label", {}, "Web address ending (slug)"), slug),
      el("div", { class: "field" }, el("label", {}, "Category"), category),
      el("div", { class: "row" },
        el("button", { type: "submit", value: "cancel" }, "Cancel"),
        el("button", { type: "button", class: "primary", onclick: () => {
          const brand = { _new: true, slug: slug.value.trim(), name: name.value.trim(), category: category.value,
            aliases: [name.value.trim() + " customer service", name.value.trim() + " phone number"],
            phone: null, phoneNote: "", phoneAltNote: "", chatType: "form", chatUrl: "", chatLabel: "",
            hours: { mode: "unspecified", text: "" }, verifiedDate: "", sourceUrl: "", sourceLabel: "",
            commonIssues: Array.from({ length: 5 }, () => ({ issue: "", solution: "" })),
            avgWaitTime: "", bestTimeToCall: "", scamWarningNote: "" };
          state = Object.assign({}, state, { data: Object.assign({}, state.data, { brands: state.data.brands.concat([brand]) }), tab: "brands", brandIndex: state.data.brands.length });
          box.close();
          render();
          scheduleValidate();
        } }, "Create")));
    name.focus();
  }

  function confirmDelete(idx) {
    const brand = state.data.brands[idx];
    const box = dialog("Delete " + (brand.name || "this brand") + "?",
      el("p", {}, "Its page will disappear from the site (the address will show 'not found') and it will be removed from the home page and search. Nothing happens until you press Save and Publish. A backup of the previous file is kept."),
      el("div", { class: "row" },
        el("button", { type: "submit", value: "cancel" }, "Keep it"),
        el("button", { type: "button", class: "danger__button", onclick: () => {
          const site = Object.assign({}, state.data.site, { featuredBrands: (state.data.site.featuredBrands || []).filter((s) => s !== brand.slug) });
          state = Object.assign({}, state, { data: Object.assign({}, state.data, { site, brands: state.data.brands.filter((_, n) => n !== idx) }), brandIndex: null });
          box.close();
          render();
          scheduleValidate();
        } }, "Delete brand")));
  }

  async function openPublish() {
    const box = dialog("Publish to the live site", el("p", {}, "Checking GitHub…"));
    const result = await api("GET", "/api/status?fetch=1");
    if (!result.ok) { box.close(); notice(result.payload.error || "Could not check the status.", "error"); return; }
    const { git, summary, defaultMessage } = result.payload;
    const message = el("textarea", { rows: "2", value: defaultMessage });
    const confirm = el("input", { type: "checkbox" });
    const go = el("button", { type: "button", class: "primary", disabled: true }, "Publish now");
    const blockers = [];
    if (isDirty()) blockers.push("You have unsaved changes. Save first, then publish.");
    if (state.report.errors.length) blockers.push("Fix the errors first.");
    if (git.branch !== "main") blockers.push("This folder is on '" + git.branch + "', not 'main'.");
    if (git.behind > 0) blockers.push("GitHub has " + git.behind + " newer change(s). Run 'git pull --no-rebase --no-edit' in the project folder, reload this page, then publish.");
    if (git.fetchError) blockers.push("Could not reach GitHub: " + git.fetchError);
    if (!git.dataChanged) blockers.push("There is nothing new to publish.");
    const refresh = () => { go.disabled = blockers.length > 0 || !confirm.checked || message.value.trim() === ""; };
    confirm.addEventListener("change", refresh);
    message.addEventListener("input", refresh);
    go.addEventListener("click", async () => {
      go.disabled = true;
      go.textContent = "Publishing…";
      const published = await api("POST", "/api/publish", { message: message.value, confirm: true });
      box.close();
      if (published.ok) notice("Published (" + published.payload.commit + "). The live site usually updates in 1 to 2 minutes.", "ok");
      else notice(published.payload.error || "Publishing failed.", "error");
      loadStatus();
    });
    const list = (title, items) => items.length ? [el("h3", {}, title), el("ul", {}, items.map((i) => el("li", {}, i)))] : [];
    box.querySelector("form").replaceChildren(el("div", {},
      el("h2", {}, "Publish to the live site"),
      blockers.length ? el("div", { class: "blockers" }, blockers.map((b) => el("p", {}, b))) : null,
      list("Brands changed", summary.brandsChanged), list("Brands added", summary.brandsAdded), list("Brands removed", summary.brandsRemoved),
      list("Categories", summary.categoriesAdded.concat(summary.categoriesChanged)), summary.siteChanged ? list("Site settings", ["edited"]) : [],
      git.ahead > 0 ? el("p", { class: "field__help" }, git.ahead + " earlier commit(s) not yet on GitHub will also go live.") : null,
      git.otherChanged.length ? el("p", { class: "field__help" }, "Not part of this publish: " + git.otherChanged.join(", ")) : null,
      el("div", { class: "field" }, el("label", {}, "Short description of the change"), message),
      el("label", { class: "check" }, confirm, "I have looked at the preview and the changes above"),
      el("div", { class: "row" }, el("button", { type: "submit", value: "cancel" }, "Cancel"), go)));
    refresh();
  }

  // ---------- actions ----------
  function openPreview(path) {
    if (!state.previewPort) { notice("The preview server is not running.", "error"); return; }
    if (isDirty()) notice("The preview shows your last saved version. Save to see new changes.", "info");
    window.open("http://127.0.0.1:" + state.previewPort + (path || "/"), "_blank", "noopener");
  }

  async function save() {
    if (state.busy) return;
    state = Object.assign({}, state, { busy: true });
    renderChrome();
    const result = await api("PUT", "/api/data", { data: clean(state.data), hash: state.hash });
    state = Object.assign({}, state, { busy: false });
    if (result.ok) {
      const saved = result.payload;
      state = Object.assign({}, state, { data: saved.data, hash: saved.hash, savedJson: JSON.stringify(saved.data), report: { errors: [], warnings: saved.warnings } });
      notice(saved.build.ok ? "Saved, and the preview site was rebuilt." : "Saved, but the rebuild failed: " + saved.build.output, saved.build.ok ? "ok" : "error");
      render();
      loadStatus();
    } else if (result.status === 422) {
      state = Object.assign({}, state, { report: { errors: result.payload.errors, warnings: result.payload.warnings } });
      notice("Not saved: please fix the errors.", "error");
      render();
    } else {
      notice(result.payload.error || "Saving failed.", "error");
      renderChrome();
    }
  }

  async function loadStatus() {
    const result = await api("GET", "/api/status");
    if (result.ok) state = Object.assign({}, state, { previewPort: result.payload.previewPort });
  }

  async function load() {
    const result = await api("GET", "/api/data");
    if (!result.ok) { notice(result.payload.error || "Could not load the data.", "error"); return; }
    const { data, hash, options } = result.payload;
    const firstCategory = Object.keys(data.categories)[0];
    state = Object.assign({}, state, { data, hash, options, savedJson: JSON.stringify(data), categoryKey: firstCategory });
    await loadStatus();
    render();
    scheduleValidate();
  }

  document.querySelectorAll(".tab").forEach((button) => button.addEventListener("click", () => {
    state = Object.assign({}, state, { tab: button.dataset.tab });
    render();
  }));
  document.getElementById("btn-save").addEventListener("click", save);
  document.getElementById("btn-preview").addEventListener("click", () => openPreview("/"));
  document.getElementById("btn-publish").addEventListener("click", openPublish);
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); save(); }
  });
  window.addEventListener("beforeunload", (event) => { if (state.data && isDirty()) { event.preventDefault(); event.returnValue = ""; } });
  load();
})();
