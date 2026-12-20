// Read and write one file in the GitHub repository through the REST API.
// The access token is only ever sent to api.github.com and never appears in
// an error message or a response.

export class ConflictError extends Error {}
export class GithubError extends Error {}

const API = "https://api.github.com";

export function toBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

export function fromBase64Utf8(base64) {
  const binary = atob(base64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function createGithub({ fetch: doFetch, token, repo, branch = "main", path = "data/brands.json" }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "")) throw new GithubError("GITHUB_REPO must look like owner/name.");
  const url = `${API}/repos/${repo}/contents/${path}`;
  const baseHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "aicrazed-admin",
  };

  function rejectBadStatus(status, doing) {
    if (status === 401 || status === 403) throw new GithubError("GitHub refused the access token. Check GITHUB_TOKEN and its permissions.");
    if (status === 404) throw new GithubError("GitHub could not find the repository or file. Check GITHUB_REPO and the token's access.");
    throw new GithubError(`GitHub answered ${status} while ${doing}.`);
  }

  return {
    async read() {
      const response = await doFetch(`${url}?ref=${encodeURIComponent(branch)}`, { headers: baseHeaders });
      if (!response.ok) rejectBadStatus(response.status, "reading the data file");
      const body = await response.json();
      if (body.encoding !== "base64" || typeof body.content !== "string" || typeof body.sha !== "string") {
        throw new GithubError("GitHub sent the data file in an unexpected form.");
      }
      return { text: fromBase64Utf8(body.content), sha: body.sha };
    },

    async write({ text, sha, message, author }) {
      const response = await doFetch(url, {
        method: "PUT",
        headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders),
        body: JSON.stringify({ message, content: toBase64Utf8(text), sha, branch, committer: author, author }),
      });
      if (response.status === 409 || response.status === 422) {
        const detail = await response.text();
        if (response.status === 409 || /does not match|sha/i.test(detail)) {
          throw new ConflictError("The data changed on GitHub since it was loaded.");
        }
        throw new GithubError("GitHub rejected the change (422).");
      }
      if (!response.ok) rejectBadStatus(response.status, "saving the change");
      const body = await response.json();
      return { sha: body.content.sha, commit: { sha: body.commit.sha, url: body.commit.html_url } };
    },
  };
}
