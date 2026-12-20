import { assert, assertEqual } from "./harness.js";
import {
  b64urlDecode, b64urlEncode, base32Decode, clearFailures, clearedCookie, constantTimeEqual, hashPassword,
  lockStatus, parseCookies, parseUsers, recordFailure, sessionCookie, signSession, totpCode, verifyPassword,
  verifySession, verifyTotp, COOKIE_NAME, MAX_FAILURES, LOCK_MS,
} from "../netlify/lib/auth.js";
import { memoryKv } from "../netlify/lib/kv.js";

const SECRET = "x".repeat(40);

export async function tests() {
  const vectors = await (await fetch("/tests/vectors/auth_vectors.json")).json();
  const list = [];
  const add = (name, fn) => list.push({ name, fn });

  add("base64url round trip", () => {
    const bytes = Uint8Array.from([0, 1, 250, 251, 252, 253, 254, 255]);
    assertEqual(Array.from(b64urlDecode(b64urlEncode(bytes))), Array.from(bytes));
    assert(!/[+/=]/.test(b64urlEncode(bytes)), "url-safe characters only");
  });

  add("constantTimeEqual", () => {
    assert(constantTimeEqual(Uint8Array.from([1, 2]), Uint8Array.from([1, 2])));
    assert(!constantTimeEqual(Uint8Array.from([1, 2]), Uint8Array.from([1, 3])));
    assert(!constantTimeEqual(Uint8Array.from([1, 2]), Uint8Array.from([1, 2, 3])));
  });

  add("verifies the hash made by the Python tool", async () => {
    assert(await verifyPassword(vectors.password, vectors.hash, { minIterations: 1000 }), "Python hash should verify");
  });
  add("rejects a wrong password for the Python hash", async () => {
    assert(!(await verifyPassword("wrong horse battery", vectors.hash, { minIterations: 1000 })));
  });
  add("JavaScript hashing equals the Python hash for the same salt", async () => {
    const made = await hashPassword(vectors.password, { salt: Uint8Array.from(vectors.salt_bytes), iterations: vectors.iterations });
    assertEqual(made, vectors.hash);
  });
  add("refuses hashes with too few iterations by default", async () => {
    assert(!(await verifyPassword(vectors.password, vectors.hash)), "1000 iterations is below the minimum");
  });
  add("refuses malformed hashes", async () => {
    for (const bad of ["", "plain", "pbkdf2$x$y", "sha1$1000$AA$AA", null, undefined, "pbkdf2$1000$!!$!!"]) {
      assert(!(await verifyPassword("x", bad, { minIterations: 1 })), "should reject " + bad);
    }
  });

  add("session round trip", async () => {
    const token = await signSession({ u: "rameez", exp: 2000 }, SECRET);
    assertEqual((await verifySession(token, SECRET, 1000)).u, "rameez");
  });
  add("session expires", async () => {
    const token = await signSession({ u: "rameez", exp: 1000 }, SECRET);
    assertEqual(await verifySession(token, SECRET, 1000), null);
    assertEqual(await verifySession(token, SECRET, 1001), null);
  });
  add("session with another secret is refused", async () => {
    const token = await signSession({ u: "rameez", exp: 2000 }, SECRET);
    assertEqual(await verifySession(token, "y".repeat(40), 1000), null);
  });
  add("tampered session is refused", async () => {
    const token = await signSession({ u: "rameez", exp: 2000 }, SECRET);
    const [body, sig] = token.split(".");
    const forged = b64urlEncode(new TextEncoder().encode(JSON.stringify({ u: "admin", exp: 9999999999 })));
    assertEqual(await verifySession(forged + "." + sig, SECRET, 1000), null);
    assertEqual(await verifySession(body + "." + sig.slice(0, -2) + "AA", SECRET, 1000), null);
  });
  add("garbage sessions are refused", async () => {
    for (const bad of [undefined, null, "", "a", "a.b", "a.b.c", ".", "!!.!!"]) assertEqual(await verifySession(bad, SECRET, 1), null, String(bad));
  });

  add("cookie parsing and flags", () => {
    assertEqual(parseCookies("a=1; " + COOKIE_NAME + "=tok; b=2"), { a: "1", [COOKIE_NAME]: "tok", b: "2" });
    assertEqual(parseCookies(null), {});
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) assert(sessionCookie("t").includes(flag), flag);
    assert(!sessionCookie("t").includes("Domain"), "__Host- cookies must not set Domain");
    assert(clearedCookie().includes("Max-Age=0"));
  });

  add("users config", () => {
    const users = parseUsers('{"Rameez":{"hash":"pbkdf2$1$a$b","totp":"ABC"},"harsh":"pbkdf2$1$a$b"}');
    assertEqual(users.get("rameez").totp, "ABC");
    assertEqual(users.get("harsh").totp, null);
    for (const bad of ["", "{", "[]", "{}", '{"a":{}}', '{"a":"plain"}']) {
      let threw = false;
      try { parseUsers(bad); } catch (e) { threw = true; }
      assert(threw, "should reject " + bad);
    }
  });

  add("base32 decoding", () => assertEqual(Array.from(base32Decode("GEZDGNBVGY3TQOJQ")), Array.from(new TextEncoder().encode("1234567890"))));
  add("TOTP matches the RFC 6238 test value (8 digits)", async () => assertEqual(await totpCode(vectors.totp.secret_base32, Math.floor(vectors.totp.time / 30), 8), vectors.totp.digits8));
  add("TOTP 6 digits", async () => assertEqual(await totpCode(vectors.totp.secret_base32, Math.floor(vectors.totp.time / 30), 6), vectors.totp.digits6));
  add("TOTP verification returns the step and allows one step of drift", async () => {
    const t = vectors.totp;
    assertEqual(await verifyTotp(t.secret_base32, t.digits6, t.time), 1);
    assertEqual(await verifyTotp(t.secret_base32, t.digits6, t.time + 30), 1);
    assertEqual(await verifyTotp(t.secret_base32, t.digits6, t.time + 90), null);
    assertEqual(await verifyTotp(t.secret_base32, "12345", t.time), null);
    assertEqual(await verifyTotp(t.secret_base32, "abcdef", t.time), null);
  });

  add("lockout after repeated failures, then recovery", async () => {
    const kv = memoryKv();
    const now = 1_000_000;
    for (let i = 0; i < MAX_FAILURES - 1; i += 1) await recordFailure(kv, "k", now + i);
    assertEqual((await lockStatus(kv, "k", now + 10)).locked, false);
    await recordFailure(kv, "k", now + 10);
    const locked = await lockStatus(kv, "k", now + 20);
    assert(locked.locked && locked.retryAfterSec > 0, "should be locked");
    assertEqual((await lockStatus(kv, "k", now + LOCK_MS + 20)).locked, false, "lock expires");
    await clearFailures(kv, "k");
    assertEqual(kv.size(), 0);
  });
  add("old failures fall out of the window", async () => {
    const kv = memoryKv();
    for (let i = 0; i < MAX_FAILURES - 1; i += 1) await recordFailure(kv, "k", 1000 + i);
    await recordFailure(kv, "k", 1000 + 16 * 60 * 1000);
    assertEqual((await lockStatus(kv, "k", 1000 + 16 * 60 * 1000 + 1)).locked, false);
  });

  return list;
}
