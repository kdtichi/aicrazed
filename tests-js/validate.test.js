import { assert, assertEqual } from "./harness.js";
import { validate, changeWarnings, stampUpdated, summarize, defaultCommitMessage, serialize } from "../netlify/lib/validate.js";

const clone = (v) => JSON.parse(JSON.stringify(v));

function applyOps(base, ops) {
  let data = clone(base);
  for (const op of ops) {
    if (op.op === "copy_brand") {
      data.brands.push(Object.assign(clone(data.brands[0]), op.set));
      continue;
    }
    if (op.path.length === 0) { data = clone(op.value); continue; }
    let target = data;
    for (const key of op.path.slice(0, -1)) target = target[key];
    const last = op.path[op.path.length - 1];
    if (op.op === "set") target[last] = clone(op.value === undefined ? null : op.value);
    else delete target[last];
  }
  return data;
}

export async function tests() {
  const vectors = await (await fetch("/tests/vectors/validate_vectors.json")).json();
  const raw = await (await fetch("/data/brands.json")).text();
  const list = [];

  for (const c of vectors.validate) {
    list.push({ name: "validate: " + c.name, fn: () => assertEqual(validate(applyOps(vectors.base, c.ops), vectors.today), c.expect) });
  }
  for (const c of vectors.change) {
    list.push({ name: "change: " + c.name, fn: () => assertEqual(changeWarnings(applyOps(vectors.base, c.old), applyOps(vectors.base, c.new)), c.expect) });
  }
  for (const c of vectors.stamp) {
    list.push({ name: "stamp: " + c.name, fn: () => {
      const stamped = stampUpdated(applyOps(vectors.base, c.old), applyOps(vectors.base, c.new), vectors.today);
      const result = {};
      for (const [key, cat] of Object.entries(stamped.categories)) result[key] = cat.updated === undefined ? null : cat.updated;
      assertEqual(result, c.expect);
    } });
  }
  for (const c of vectors.summary) {
    list.push({ name: "summary: " + c.name, fn: () => {
      const summary = summarize(applyOps(vectors.base, c.old), applyOps(vectors.base, c.new));
      assertEqual({ summary, message: defaultCommitMessage(summary) }, c.expect);
    } });
  }
  list.push({ name: "real data file re-serialises byte for byte", fn: () => assert(serialize(JSON.parse(raw)) === raw, "serialize(parse(file)) differs from the file") });
  list.push({ name: "real data file has no errors", fn: () => assertEqual(validate(JSON.parse(raw), "2099-01-01").errors, []) });
  list.push({ name: "inputs are not modified", fn: () => {
    const data = applyOps(vectors.base, [{ op: "set", path: ["brands", 0, "phone"], value: "1-800-555-0199" }]);
    const before = JSON.stringify(data);
    validate(data, vectors.today);
    changeWarnings(vectors.base, data);
    stampUpdated(vectors.base, data, vectors.today);
    summarize(vectors.base, data);
    assert(JSON.stringify(data) === before, "validate/stamp mutated its input");
  } });
  return list;
}
