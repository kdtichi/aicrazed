import { el, todayLocal } from "./dom.js";
import { checkbox, field, grid, issuesToText, select, textArea, textInput, textToIssues, wide } from "./forms.js";

const CHAT_LABELS = { chat: "Live chat", form: "Contact form or ticket", none: "Help center only" };
const HOURS_LABELS = { "247": "Open 24/7", unspecified: "Not published, or varies", detailed: "One daily window" };
const DAYS_LABELS = { daily: "Every day", weekdays: "Monday to Friday" };

function brandList(ctx) {
  const list = el("ul", { class: "rows" });
  const fill = () => {
    const state = ctx.get();
    const needle = state.filter.trim().toLowerCase();
    list.replaceChildren(...state.data.brands.map((brand, index) => ({ brand, index }))
      .filter(({ brand }) => !needle || (brand.name + " " + brand.slug).toLowerCase().includes(needle))
      .map(({ brand, index }) => el("li", {},
        el("button", { type: "button", class: "row" + (index === state.brandIndex ? " is-active" : ""), "data-slug": brand.slug, onclick: () => ctx.go({ brandIndex: index }) },
          el("span", { class: "row__name" }, brand.name || "(unnamed)"),
          brand._new ? el("span", { class: "row__tag" }, "new") : null,
          el("span", { class: "row__meta" }, (state.data.categories[brand.category] || { label: "" }).label),
          el("span", { class: "row__dot row__dot--" + (ctx.statusOf(brand.slug) || "none"), "aria-hidden": "true" })))));
  };
  const search = el("input", { type: "search", class: "search", placeholder: "Search brands", "aria-label": "Search brands", value: ctx.get().filter,
    oninput: (e) => { ctx.setFilter(e.target.value); fill(); } });
  fill();
  return el("aside", { class: "list" }, search, list);
}

function hoursBlock(ctx, idx) {
  const state = ctx.get();
  const hours = state.data.brands[idx].hours || { mode: "unspecified", text: "" };
  const setHours = (key) => (value) => ctx.edit(["brands", idx, "hours", key], value);
  const defaults = {
    "247": { mode: "247" },
    unspecified: { mode: "unspecified", text: hours.text || "" },
    detailed: { mode: "detailed", tz: "America/New_York", start: "09:00", end: "17:00", days: "weekdays" },
  };
  const block = el("div", { class: "hours" });
  const draw = () => {
    const current = ctx.get().data.brands[idx].hours;
    block.replaceChildren(grid(
      field("Support hours", select(state.options.hoursModes.map((m) => [m, HOURS_LABELS[m] || m]), current.mode, (mode) => {
        ctx.edit(["brands", idx, "hours"], defaults[mode]);
        draw();
        ctx.applyIssues();
      }), "hours.mode"),
      current.mode === "unspecified" ? field("Hours, in a sentence", textInput(current.text, setHours("text")), "hours.text", "Say exactly what the company states. If it states none, say so.") : null,
      current.mode === "detailed" ? [
        field("Time zone", select(state.options.timezones.map((z) => [z, z]), current.tz, setHours("tz")), "hours.tz"),
        field("Opens (24-hour, e.g. 09:00)", textInput(current.start, setHours("start")), "hours.start"),
        field("Closes (24-hour, e.g. 17:00)", textInput(current.end, setHours("end")), "hours.end"),
        field("Days", select(state.options.hoursDays.map((d) => [d, DAYS_LABELS[d] || d]), current.days, setHours("days")), "hours.days"),
      ] : null));
  };
  draw();
  return block;
}

function brandForm(ctx) {
  const state = ctx.get();
  const idx = state.brandIndex;
  const brand = state.data.brands[idx];
  if (!brand) return el("section", { class: "form" }, el("p", { class: "empty" }, "Pick a brand on the left, or press + NEW BRAND."));
  const set = (key) => (value) => ctx.edit(["brands", idx, key], value);
  const categories = Object.entries(state.data.categories).map(([key, cat]) => [key, cat.label]);
  const title = el("h1", {}, brand.name || "New brand");

  const phoneInput = textInput(brand.phone, set("phone"), { inputmode: "tel", disabled: brand.phone === null });
  const noPhone = checkbox("This company publishes no public phone number", brand.phone === null, (on) => {
    phoneInput.disabled = on;
    phoneInput.value = "";
    ctx.edit(["brands", idx, "phone"], on ? null : "");
  });
  const slugInput = textInput(brand.slug, () => {}, { readonly: !brand._new });
  if (brand._new) slugInput.addEventListener("change", (e) => { ctx.edit(["brands", idx, "slug"], e.target.value.trim()); ctx.go({}); });
  const dateInput = el("input", { type: "text", placeholder: "YYYY-MM-DD", value: brand.verifiedDate || "", oninput: (e) => ctx.edit(["brands", idx, "verifiedDate"], e.target.value) });
  const todayButton = el("button", { type: "button", class: "small", onclick: () => { dateInput.value = todayLocal(); ctx.edit(["brands", idx, "verifiedDate"], todayLocal()); } }, "I rechecked it today");
  const featured = (state.data.site.featuredBrands || []).includes(brand.slug);

  return el("section", { class: "form" },
    title,
    grid(
      field("Slug (URL) · fixed", slugInput, "slug", brand._new ? "Letters, numbers and hyphens. It becomes the page address and cannot be changed later." : null),
      field("Name", textInput(brand.name, (v) => { title.textContent = v || "New brand"; set("name")(v); }), "name"),
      field("Category", select(categories, brand.category, set("category")), "category"),
      field("Phone", phoneInput, "phone", "Copy it from the company's own official page. Never guess or use a number from another site."),
      wide(noPhone),
      field("Last checked (YYYY-MM-DD)", el("div", { class: "inline" }, dateInput, todayButton), "verifiedDate", "The day you actually checked the company's page. Do not change it just to look fresh."),
      field("Chat / help URL", textInput(brand.chatUrl, set("chatUrl")), "chatUrl"),
      field("Chat type", select(state.options.chatTypes.map((t) => [t, CHAT_LABELS[t] || t]), brand.chatType, set("chatType")), "chatType"),
      field("Chat button text", textInput(brand.chatLabel, set("chatLabel")), "chatLabel"),
      field("Official source URL", textInput(brand.sourceUrl, set("sourceUrl")), "sourceUrl", "The company's own page. Not a forum, a review site or an aggregator."),
      field("Source name", textInput(brand.sourceLabel, set("sourceLabel")), "sourceLabel"),
      field("Phone line label (only if not general customer service)", textInput(brand.phoneLineLabel, set("phoneLineLabel")), "phoneLineLabel", "For example: technical support line (website and account issues)."),
      field("Short note under the number", textInput(brand.phoneNote, set("phoneNote")), "phoneNote"),
      field("Average wait (only with a sourced figure)", textInput(brand.avgWaitTime, set("avgWaitTime")), "avgWaitTime"),
      field("Best time to call (only with a sourced figure)", textInput(brand.bestTimeToCall, set("bestTimeToCall")), "bestTimeToCall"),
      wide(field("If there is no phone number: say why", textArea(brand.phoneAltNote, 2, set("phoneAltNote")), "phoneAltNote", "Quote what the company itself says, if it says it.")),
      wide(hoursBlock(ctx, idx)),
      wide(field("Other names people search for (one per line)", textArea((brand.aliases || []).join("\n"), 3, (text) =>
        ctx.edit(["brands", idx, "aliases"], text.split("\n").map((s) => s.trim()).filter(Boolean))), "aliases")),
      wide(checkbox("Show on home", featured, (on) => ctx.toggleFeatured(brand.slug, on))),
      wide(field("Common problems & solutions (one per line: PROBLEM :: SOLUTION)", textArea(issuesToText(brand.commonIssues), 9, (text) =>
        ctx.edit(["brands", idx, "commonIssues"], textToIssues(text))), "commonIssues",
      "General, safe advice. Do not state a company's policy, refund window or procedure unless you have verified it.", true)),
      wide(field("Custom scam warning (leave empty for the standard one)", textArea(brand.scamWarningNote, 2, set("scamWarningNote")), "scamWarningNote"))),
    el("div", { class: "actions" },
      el("button", { type: "button", class: "primary", onclick: ctx.save }, "Save changes"),
      el("button", { type: "button", class: "outline", onclick: () => ctx.deleteBrand(idx) }, "Delete")));
}

export const brandsView = (ctx) => el("div", { class: "split" }, brandList(ctx), brandForm(ctx));
