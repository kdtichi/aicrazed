// Validation for data/brands.json. Runs in the Netlify function (authoritative)
// and in the admin page (live feedback). Mirrors admin/validate.py; the shared
// vectors in tests/vectors/validate_vectors.json keep the two identical.
// Pure functions only: arguments are never modified.

export const CHAT_TYPES = ["chat", "form", "none"];
export const HOURS_MODES = ["247", "unspecified", "detailed"];
export const HOURS_DAYS = ["daily", "weekdays"];
export const TIMEZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"];
export const ISSUES_MIN = 5;
export const ISSUES_MAX = 7;

const ADDRESS_FIELDS = ["streetAddress", "addressLocality", "postalCode", "addressCountry"];
const MIN_PHONE_DIGITS = 10;
const MAX_PHONE_DIGITS = 15;
const CATEGORY_TEXT_FIELDS = ["label", "navLabel", "description", "intro"];
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const TZ_RE = /^[A-Za-z_]+(?:\/[A-Za-z_]+){1,2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PHONE_CHARS_RE = /^[0-9 ()+.\-]+$/;

// Changing any of these means the company's published contact details changed.
const CONTACT_FIELDS = ["phone", "phoneNote", "phoneAltNote", "phoneLineLabel", "chatType", "chatUrl", "hours", "sourceUrl"];

const WORDING_PHRASES = [
  "official support line", "call support now", "call now", "talk to an agent",
  "we'll fix", "we will fix", "guaranteed", "we are the official",
];
const ADS_POLICY_PHRASES = [
  "account recovery", "recover your account", "reset your password", "password reset",
  "unlock your account", "login support", "locked out",
];

const issue = (path, message, kind) => (kind ? { path, message, kind } : { path, message });
const isText = (v) => typeof v === "string" && v.trim() !== "";
const norm = (v) => (v === undefined ? null : v);
const clone = (v) => JSON.parse(JSON.stringify(v));

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

function isHttpsUrl(value) {
  if (typeof value !== "string" || /\s/.test(value)) return false;
  let url;
  try { url = new URL(value); } catch (e) { return false; }
  return url.protocol === "https:" && url.host !== "" && url.hostname.includes(".");
}

function phoneOk(value) {
  if (typeof value !== "string" || !PHONE_CHARS_RE.test(value)) return false;
  const digits = (value.match(/[0-9]/g) || []).length;
  return digits >= MIN_PHONE_DIGITS && digits <= MAX_PHONE_DIGITS;
}

function dateProblem(value, latest) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return "Use the date format YYYY-MM-DD.";
  const [y, m, d] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() !== m - 1 || parsed.getUTCDate() !== d) return "That is not a real date.";
  if (value > latest) return "The 'last checked' date cannot be in the future.";
  return null;
}

function scanWording(path, text) {
  if (typeof text !== "string") return [];
  const lowered = text.toLowerCase();
  return [
    ...WORDING_PHRASES.filter((p) => lowered.includes(p)).map((p) => issue(path, `Reads as if aicrazed is the company or provides support: "${p}".`, "wording")),
    ...ADS_POLICY_PHRASES.filter((p) => lowered.includes(p)).map((p) => issue(path, `Google Ads may treat "${p}" help as third-party tech support.`, "ads-policy")),
  ];
}

function validateSite(site, brandSlugs) {
  const errors = [];
  const warnings = [];
  if (site === null || typeof site !== "object" || Array.isArray(site)) {
    return { errors: [issue("site", "Site settings are missing.")], warnings: [] };
  }
  for (const field of ["name", "domain", "tagline", "description"]) {
    if (!isText(site[field])) errors.push(issue(`site.${field}`, "This cannot be empty."));
  }
  if (!EMAIL_RE.test(String(site.contactEmail === undefined ? "" : site.contactEmail))) {
    errors.push(issue("site.contactEmail", "Enter a valid email address."));
  }
  const address = site.address;
  for (const field of ADDRESS_FIELDS) {
    if (address === null || typeof address !== "object" || !isText(address[field])) errors.push(issue(`site.address.${field}`, "This cannot be empty."));
  }
  const featured = site.featuredBrands === undefined ? [] : site.featuredBrands;
  const unknown = Array.isArray(featured) ? featured.filter((s) => !brandSlugs.includes(s)) : ["?"];
  if (unknown.length) errors.push(issue("site.featuredBrands", `Not a listed brand: ${unknown.join(", ")}.`));
  warnings.push(...scanWording("site.description", site.description));
  return { errors, warnings };
}

function validateCategories(categories) {
  if (categories === null || typeof categories !== "object" || Array.isArray(categories) || Object.keys(categories).length === 0) {
    return { errors: [issue("categories", "At least one category is required.")], warnings: [] };
  }
  const errors = [];
  const warnings = [];
  for (const [key, cat] of Object.entries(categories)) {
    const base = `categories[${key}]`;
    if (cat === null || typeof cat !== "object" || Array.isArray(cat)) {
      errors.push(issue(base, "This category is malformed."));
      continue;
    }
    if (cat.slug !== key) errors.push(issue(`${base}.slug`, `The slug must equal the category key (${key}).`));
    for (const field of ["label", "description", "intro"]) {
      if (!isText(cat[field])) errors.push(issue(`${base}.${field}`, "This cannot be empty."));
      else warnings.push(...scanWording(`${base}.${field}`, cat[field]));
    }
  }
  return { errors, warnings };
}

function validateHours(base, hours) {
  if (hours === null || typeof hours !== "object" || !HOURS_MODES.includes(hours.mode)) {
    return [issue(`${base}.mode`, "Choose 24/7, a written note, or a daily window.")];
  }
  const errors = [];
  if (hours.mode === "unspecified" && !isText(hours.text)) errors.push(issue(`${base}.text`, "Write what is known about the hours."));
  if (hours.mode === "detailed") {
    if (!TZ_RE.test(String(hours.tz === undefined ? "" : hours.tz))) errors.push(issue(`${base}.tz`, "Use a time zone name such as America/New_York."));
    for (const field of ["start", "end"]) {
      if (!TIME_RE.test(String(hours[field] === undefined ? "" : hours[field]))) errors.push(issue(`${base}.${field}`, "Use 24-hour time such as 09:00."));
    }
    if (!HOURS_DAYS.includes(hours.days)) errors.push(issue(`${base}.days`, "Choose daily or weekdays."));
  }
  return errors;
}

function validateIssues(base, issues) {
  if (!Array.isArray(issues)) return { errors: [issue(base, "Common issues must be a list.")], warnings: [] };
  const errors = [];
  const warnings = [];
  if (issues.length < ISSUES_MIN || issues.length > ISSUES_MAX) {
    warnings.push(issue(base, `Aim for ${ISSUES_MIN} to ${ISSUES_MAX} common issues (there are ${issues.length}).`));
  }
  issues.forEach((item, i) => {
    for (const field of ["issue", "solution"]) {
      const text = item !== null && typeof item === "object" ? item[field] : undefined;
      if (!isText(text)) errors.push(issue(`${base}[${i}].${field}`, "This cannot be empty."));
      else warnings.push(...scanWording(`${base}[${i}].${field}`, text));
    }
  });
  return { errors, warnings };
}

function validateBrand(brand, categories, seen, latest) {
  const slug = brand !== null && typeof brand === "object" && !Array.isArray(brand) && brand.slug !== undefined ? brand.slug : "";
  const base = `brands[${slug}]`;
  if (brand === null || typeof brand !== "object" || Array.isArray(brand)) return { errors: [issue(base, "This brand is malformed.")], warnings: [] };
  const errors = [];
  const warnings = [];

  if (typeof slug !== "string" || !SLUG_RE.test(slug)) errors.push(issue(`${base}.slug`, "Use lowercase letters, numbers and single hyphens only."));
  else if (seen.includes(slug)) errors.push(issue(`${base}.slug`, "Another brand already uses this slug."));
  if (!isText(brand.name)) errors.push(issue(`${base}.name`, "This cannot be empty."));
  if (!Object.prototype.hasOwnProperty.call(categories, brand.category)) errors.push(issue(`${base}.category`, "Choose one of the existing categories."));
  if (!Array.isArray(brand.aliases) || !brand.aliases.every(isText)) errors.push(issue(`${base}.aliases`, "Aliases must be a list of non-empty phrases."));

  if (brand.phone === null || brand.phone === undefined) {
    if (!isText(brand.phoneAltNote)) warnings.push(issue(`${base}.phoneAltNote`, "Say why there is no phone number (for example, quote the company)."));
  } else if (!phoneOk(brand.phone)) {
    errors.push(issue(`${base}.phone`, "Enter a real number (10 to 15 digits), or tick 'No public phone number'."));
  }

  if (!CHAT_TYPES.includes(brand.chatType)) errors.push(issue(`${base}.chatType`, "Choose chat, contact form or help center only."));
  for (const field of ["chatUrl", "sourceUrl"]) {
    if (!isHttpsUrl(brand[field])) errors.push(issue(`${base}.${field}`, "Enter a full https:// address with no spaces."));
  }
  for (const field of ["chatLabel", "sourceLabel"]) {
    if (!isText(brand[field])) errors.push(issue(`${base}.${field}`, "This cannot be empty."));
  }
  errors.push(...validateHours(`${base}.hours`, brand.hours));
  const problem = dateProblem(brand.verifiedDate, latest);
  if (problem) errors.push(issue(`${base}.verifiedDate`, problem));

  const issues = validateIssues(`${base}.commonIssues`, brand.commonIssues);
  errors.push(...issues.errors);
  warnings.push(...issues.warnings);
  for (const field of ["phoneNote", "phoneAltNote", "scamWarningNote", "chatLabel", "phoneLineLabel"]) {
    warnings.push(...scanWording(`${base}.${field}`, brand[field]));
  }
  return { errors, warnings };
}

// `latest` is the newest date allowed for "last checked", as YYYY-MM-DD.
export function validate(data, latest) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { errors: [issue("", "The data file is not a JSON object.")], warnings: [] };
  }
  const brands = Array.isArray(data.brands) ? data.brands : [];
  const categories = data.categories !== null && typeof data.categories === "object" && !Array.isArray(data.categories) ? data.categories : {};
  const slugs = brands.filter((b) => b !== null && typeof b === "object").map((b) => b.slug);

  const parts = [validateSite(data.site, slugs), validateCategories(data.categories)];
  const seen = [];
  for (const brand of brands) {
    parts.push(validateBrand(brand, categories, seen, latest));
    if (brand !== null && typeof brand === "object" && typeof brand.slug === "string") seen.push(brand.slug);
  }
  return { errors: parts.flatMap((p) => p.errors), warnings: parts.flatMap((p) => p.warnings) };
}

export function changeWarnings(oldData, newData) {
  const oldBySlug = new Map(((oldData && oldData.brands) || []).filter((b) => b && typeof b === "object").map((b) => [b.slug, b]));
  const found = [];
  for (const brand of (newData && newData.brands) || []) {
    const before = brand && typeof brand === "object" ? oldBySlug.get(brand.slug) : undefined;
    if (!before) continue;
    const path = `brands[${brand.slug}].verifiedDate`;
    const contactChanged = CONTACT_FIELDS.some((f) => !deepEqual(norm(before[f]), norm(brand[f])));
    const dateChanged = norm(before.verifiedDate) !== norm(brand.verifiedDate);
    if (contactChanged && !dateChanged) {
      found.push(issue(path, "Contact details changed but 'last checked' did not. Recheck the company's page and update the date.", "dates"));
    } else if (dateChanged && !contactChanged) {
      found.push(issue(path, "'Last checked' changed but no contact detail did. Only do this if you really rechecked the company's page today.", "dates"));
    }
  }
  return found;
}

// Each category whose text really changed (or is new) gets today's date as `updated`;
// unchanged categories keep theirs. It feeds the sitemap's lastmod.
export function stampUpdated(oldData, newData, today) {
  const result = clone(newData);
  const oldCats = (oldData && oldData.categories) || {};
  for (const [key, cat] of Object.entries(result.categories || {})) {
    const before = oldCats[key];
    const changed = !before || CATEGORY_TEXT_FIELDS.some((f) => norm(before[f]) !== norm(cat[f]));
    if (changed) cat.updated = today;
    else if ("updated" in before) cat.updated = before.updated;
  }
  return result;
}

export function summarize(oldData, newData) {
  const bySlug = (d) => new Map(((d && d.brands) || []).map((b) => [b.slug, b]));
  const oldBrands = bySlug(oldData);
  const newBrands = bySlug(newData);
  const oldCats = (oldData && oldData.categories) || {};
  const newCats = (newData && newData.categories) || {};
  return {
    brandsAdded: [...newBrands.keys()].filter((s) => !oldBrands.has(s)),
    brandsRemoved: [...oldBrands.keys()].filter((s) => !newBrands.has(s)),
    brandsChanged: [...newBrands.keys()].filter((s) => oldBrands.has(s) && !deepEqual(newBrands.get(s), oldBrands.get(s))),
    categoriesAdded: Object.keys(newCats).filter((k) => !(k in oldCats)),
    categoriesChanged: Object.keys(newCats).filter((k) => k in oldCats && !deepEqual(newCats[k], oldCats[k])),
    siteChanged: !deepEqual((oldData && oldData.site) || null, (newData && newData.site) || null),
  };
}

export function defaultCommitMessage(summary) {
  const parts = [];
  if (summary.brandsAdded.length) parts.push("add " + summary.brandsAdded.join(", "));
  if (summary.brandsRemoved.length) parts.push("remove " + summary.brandsRemoved.join(", "));
  if (summary.brandsChanged.length) parts.push("update " + summary.brandsChanged.join(", "));
  const cats = summary.categoriesAdded.concat(summary.categoriesChanged);
  if (cats.length) parts.push("edit categories " + cats.join(", "));
  if (summary.siteChanged) parts.push("edit site settings");
  const message = "Admin panel: " + (parts.length ? parts.join("; ") : "update site data");
  return message.length <= 100 ? message : message.slice(0, 97) + "...";
}

// The exact format the data file already uses, so diffs show only real changes.
export function serialize(data) {
  return JSON.stringify(data, null, 2) + "\n";
}
