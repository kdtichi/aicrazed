// Talks to the Netlify functions. Every request carries the custom header the server
// requires, and the browser sends the signed-in cookie by itself.

export async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-AICrazed-Admin": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await response.json(); } catch (error) { json = {}; }
  return { ok: response.ok, status: response.status, json };
}
