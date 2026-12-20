// Minimal test harness that runs in a browser (no Node needed).

export function assert(condition, label) {
  if (!condition) throw new Error(label || "assertion failed");
}

export function assertEqual(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error((label ? label + ": " : "") + "expected " + e + " but got " + a);
}

export async function assertRejects(promiseFactory, matcher, label) {
  try {
    await promiseFactory();
  } catch (error) {
    if (matcher && !String(error && error.message).includes(matcher)) {
      throw new Error((label || "rejection") + ": message was '" + error.message + "', wanted '" + matcher + "'");
    }
    return;
  }
  throw new Error((label || "call") + " should have thrown");
}

export async function runSuites(suites, log) {
  let pass = 0;
  let fail = 0;
  for (const [suite, tests] of suites) {
    for (const test of tests) {
      try {
        await test.fn();
        pass += 1;
        log("PASS " + suite + " :: " + test.name);
      } catch (error) {
        fail += 1;
        log("FAIL " + suite + " :: " + test.name + " -- " + (error && error.message));
      }
    }
  }
  return { pass, fail };
}
