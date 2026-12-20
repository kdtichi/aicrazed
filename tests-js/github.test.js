import { assert, assertEqual, assertRejects } from "./harness.js";
import { ConflictError, GithubError, createGithub, fromBase64Utf8, toBase64Utf8 } from "../netlify/lib/github.js";

const TOKEN = "ghp_SECRET_TOKEN_VALUE";

// A fake GitHub: one file with a sha, recording every request made to it.
function fakeGithub({ text = "{}\n", sha = "sha1", failWith = null } = {}) {
  const state = { text, sha, requests: [] };
  const doFetch = async (url, init = {}) => {
    state.requests.push({ url, init });
    if (failWith) return new Response(JSON.stringify({ message: failWith.message || "" }), { status: failWith.status });
    if (!init.method || init.method === "GET") {
      return new Response(JSON.stringify({ encoding: "base64", content: toBase64Utf8(state.text).replace(/(.{60})/g, "$1\n"), sha: state.sha }), { status: 200 });
    }
    const body = JSON.parse(init.body);
    if (body.sha !== state.sha) return new Response(JSON.stringify({ message: "data/brands.json does not match " + state.sha }), { status: 409 });
    state.text = fromBase64Utf8(body.content);
    state.sha = "sha" + (state.requests.length + 1);
    return new Response(JSON.stringify({ content: { sha: state.sha }, commit: { sha: "c0ffee", html_url: "https://github.com/o/r/commit/c0ffee" } }), { status: 200 });
  };
  return { state, doFetch };
}

const make = (fake, overrides = {}) => createGithub(Object.assign({ fetch: fake.doFetch, token: TOKEN, repo: "kdtichi/aicrazed" }, overrides));

export async function tests() {
  const list = [];
  const add = (name, fn) => list.push({ name, fn });

  add("base64 handles non-ASCII text and large inputs", () => {
    const text = "Café – 電話 ✓ " + "x".repeat(200000);
    assertEqual(fromBase64Utf8(toBase64Utf8(text)) === text, true);
  });

  add("read returns text and sha, using the token only in the header", async () => {
    const fake = fakeGithub({ text: '{"a":"é"}\n' });
    const file = await make(fake).read();
    assertEqual(file, { text: '{"a":"é"}\n', sha: "sha1" });
    const request = fake.state.requests[0];
    assert(request.url.startsWith("https://api.github.com/repos/kdtichi/aicrazed/contents/data/brands.json?ref=main"), request.url);
    assert(request.init.headers.Authorization === "Bearer " + TOKEN);
    assert(!request.url.includes(TOKEN), "token must not be in the URL");
  });

  add("write sends the new content with the old sha and returns the new one", async () => {
    const fake = fakeGithub();
    const result = await make(fake).write({ text: '{"b":1}\n', sha: "sha1", message: "Update", author: { name: "n", email: "e@example.com" } });
    assertEqual(result, { sha: "sha2", commit: { sha: "c0ffee", url: "https://github.com/o/r/commit/c0ffee" } });
    const body = JSON.parse(fake.state.requests[0].init.body);
    assertEqual({ message: body.message, branch: body.branch, sha: body.sha, author: body.author, committer: body.committer }, { message: "Update", branch: "main", sha: "sha1", author: { name: "n", email: "e@example.com" }, committer: { name: "n", email: "e@example.com" } });
    assertEqual(fake.state.text, '{"b":1}\n');
  });

  add("stale sha is a ConflictError and changes nothing", async () => {
    const fake = fakeGithub({ sha: "sha9" });
    await assertRejects(() => make(fake).write({ text: "x", sha: "stale", message: "m", author: {} }), "changed on GitHub");
    let kind = null;
    try { await make(fake).write({ text: "x", sha: "stale", message: "m", author: {} }); } catch (e) { kind = e instanceof ConflictError; }
    assertEqual(kind, true);
    assertEqual(fake.state.text, "{}\n");
  });

  add("bad token, missing repo and server errors give safe messages", async () => {
    for (const [status, wanted] of [[401, "refused the access token"], [403, "refused the access token"], [404, "could not find"], [500, "answered 500"]]) {
      const fake = fakeGithub({ failWith: { status } });
      let message = "";
      try { await make(fake).read(); } catch (e) { message = e.message; assert(e instanceof GithubError); }
      assert(message.includes(wanted), status + ": " + message);
      assert(!message.includes(TOKEN), "token leaked into an error message");
    }
  });

  add("422 unrelated to the sha is a plain GithubError", async () => {
    const fake = fakeGithub({ failWith: { status: 422, message: "Invalid request." } });
    let conflict = null;
    try { await make(fake).write({ text: "x", sha: "s", message: "m", author: {} }); } catch (e) { conflict = e instanceof ConflictError; }
    assertEqual(conflict, false);
  });

  add("repository name is validated", () => {
    for (const bad of ["", "no-slash", "a/b/c", "a b/c", undefined]) {
      let threw = false;
      try { createGithub({ fetch: () => {}, token: "t", repo: bad }); } catch (e) { threw = true; }
      assert(threw, "should reject " + bad);
    }
  });

  return list;
}

export { fakeGithub };
