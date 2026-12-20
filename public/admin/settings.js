import { el } from "./dom.js";
import { field, grid, select, textArea, textInput, wide } from "./forms.js";

export function homeGridView(ctx) {
  const state = ctx.get();
  const featured = state.data.site.featuredBrands || [];
  const names = new Map(state.data.brands.map((b) => [b.slug, b.name]));
  const replace = (next) => { ctx.edit(["site", "featuredBrands"], next); ctx.render(); };
  const move = (i, by) => {
    const next = featured.slice();
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item);
    replace(next);
  };
  const addable = state.data.brands.filter((b) => !featured.includes(b.slug) && b.slug);
  let chosen = addable.length ? addable[0].slug : "";
  return el("section", { class: "form form--narrow" },
    el("h1", {}, "Home grid"),
    el("p", { class: "field__help" }, "The brands shown on the home page, in this order. Search always covers every brand."),
    el("div", { class: "field", "data-field": "featuredBrands" }, el("div", { class: "field__msg", role: "alert" })),
    el("ul", { class: "rows rows--plain" }, featured.map((slug, i) => el("li", { class: "grid-row" },
      el("span", { class: "row__name" }, names.get(slug) || slug),
      el("span", { class: "inline" },
        el("button", { type: "button", class: "small", disabled: i === 0, onclick: () => move(i, -1) }, "Up"),
        el("button", { type: "button", class: "small", disabled: i === featured.length - 1, onclick: () => move(i, 1) }, "Down"),
        el("button", { type: "button", class: "small", onclick: () => replace(featured.filter((s) => s !== slug)) }, "Remove"))))),
    addable.length ? el("div", { class: "inline add-row" },
      select(addable.map((b) => [b.slug, b.name]), chosen, (v) => { chosen = v; }),
      el("button", { type: "button", class: "outline", onclick: () => replace(featured.concat([chosen])) }, "Add to home")) : null);
}

export function categoriesView(ctx) {
  const state = ctx.get();
  const entries = Object.entries(state.data.categories);
  const key = state.categoryKey && state.data.categories[state.categoryKey] ? state.categoryKey : entries[0][0];
  const category = state.data.categories[key];
  const set = (name) => (value) => ctx.edit(["categories", key, name], value);
  const list = el("aside", { class: "list" }, el("ul", { class: "rows" }, entries.map(([k, c]) => el("li", {},
    el("button", { type: "button", class: "row" + (k === key ? " is-active" : ""), onclick: () => ctx.go({ categoryKey: k }) },
      el("span", { class: "row__name" }, c.label), el("span", { class: "row__meta" }, k))))));
  return el("div", { class: "split" }, list, el("section", { class: "form" },
    el("h1", {}, category.label),
    grid(
      field("Slug (URL) · fixed", textInput(key, () => {}, { readonly: true }), "slug"),
      field("Name", textInput(category.label, set("label")), "label"),
      field("Short name for the menu (optional)", textInput(category.navLabel, set("navLabel")), "navLabel"),
      wide(field("One-line description", textArea(category.description, 2, set("description")), "description")),
      wide(field("Introduction", textArea(category.intro, 10, set("intro")), "intro", "Saving changed text also updates this page's 'last updated' date automatically."))),
    el("div", { class: "actions" }, el("button", { type: "button", class: "primary", onclick: ctx.save }, "Save changes"))));
}

export function settingsView(ctx) {
  const site = ctx.get().data.site;
  const set = (name) => (value) => ctx.edit(["site", name], value);
  const setAddress = (name) => (value) => ctx.edit(["site", "address", name], value);
  return el("section", { class: "form" },
    el("h1", {}, "Settings"),
    grid(
      field("Site name · fixed", textInput(site.name, () => {}, { readonly: true }), "name"),
      field("Domain · fixed", textInput(site.domain, () => {}, { readonly: true }), "domain"),
      field("Tagline", textInput(site.tagline, set("tagline")), "tagline"),
      field("Contact email", textInput(site.contactEmail, set("contactEmail")), "contactEmail"),
      wide(field("Description", textArea(site.description, 3, set("description")), "description")),
      field("Street address", textInput(site.address.streetAddress, setAddress("streetAddress")), "address.streetAddress"),
      field("City", textInput(site.address.addressLocality, setAddress("addressLocality")), "address.addressLocality"),
      field("Postal code", textInput(site.address.postalCode, setAddress("postalCode")), "address.postalCode"),
      field("Country code", textInput(site.address.addressCountry, setAddress("addressCountry")), "address.addressCountry")),
    el("div", { class: "actions" }, el("button", { type: "button", class: "primary", onclick: ctx.save }, "Save changes")));
}
