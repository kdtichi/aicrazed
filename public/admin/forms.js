import { el, nextId } from "./dom.js";

export const SEPARATOR = " :: ";

export const issuesToText = (issues) => (issues || []).map((i) => i.issue + SEPARATOR + i.solution).join("\n");

export function textToIssues(text) {
  return text.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const at = line.indexOf("::");
    return at < 0 ? { issue: line, solution: "" } : { issue: line.slice(0, at).trim(), solution: line.slice(at + 2).trim() };
  });
}

// A labelled field. `path` ties it to validation messages; `collect` also shows
// messages for anything beneath it (the problems list).
export function field(label, input, path, help, collect) {
  const id = nextId();
  input.id = id;
  return el("div", { class: "field", "data-field": path, "data-collect": collect ? "1" : null },
    el("label", { for: id }, label), input,
    help ? el("p", { class: "field__help" }, help) : null,
    el("div", { class: "field__msg", role: "alert" }));
}

export const textInput = (value, onInput, extra) =>
  el("input", Object.assign({ type: "text", value: value === null || value === undefined ? "" : value, oninput: (e) => onInput(e.target.value) }, extra));

export const textArea = (value, rows, onInput) =>
  el("textarea", { rows: String(rows), value: value || "", oninput: (e) => onInput(e.target.value) });

export const select = (pairs, value, onChange) =>
  el("select", { onchange: (e) => onChange(e.target.value) },
    pairs.map(([val, text]) => el("option", { value: val, selected: val === value }, text)));

export const checkbox = (label, checked, onChange) =>
  el("label", { class: "check" }, el("input", { type: "checkbox", checked: Boolean(checked), onchange: (e) => onChange(e.target.checked) }), label);

export const grid = (...children) => el("div", { class: "grid" }, children);
export const wide = (child) => el("div", { class: "grid__wide" }, child);
