// Small DOM helpers. Pages are built from elements and text nodes, never from HTML
// strings, so nothing typed into the CMS can ever run as markup.

const PROPERTIES = new Set(["value", "checked", "disabled", "selected"]);

export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([key, value]) => {
    if (value === null || value === undefined || value === false) return;
    if (key === "class") node.className = value;
    else if (PROPERTIES.has(key)) node[key] = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  });
  children.flat(Infinity).forEach((child) => {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  });
  return node;
}

export function setIn(obj, path, value) {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const copy = Array.isArray(obj) ? obj.slice() : Object.assign({}, obj);
  copy[head] = setIn(obj == null ? undefined : obj[head], rest, value);
  return copy;
}

export const clone = (value) => JSON.parse(JSON.stringify(value));
export const todayLocal = () => new Date().toLocaleDateString("en-CA");
export const tomorrowUtc = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
export const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function cleanForSave(data) {
  const copy = clone(data);
  copy.brands.forEach((brand) => { delete brand._new; });
  return copy;
}

let counter = 0;
export const nextId = () => "f" + (++counter);
