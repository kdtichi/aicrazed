// Privacy-friendly page view counter. Sends the page path and the referring site's
// address to our own server, nothing else: no cookies, no stored identifiers.
// Skipped for Do Not Track / Global Privacy Control, the private admin pages, and
// browsers where the owner switched counting off.
(function () {
  "use strict";
  var NO_COUNT_KEY = "aicrazed-no-count";
  try {
    if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true) return;
    if (location.pathname.indexOf("/admin") === 0) return;
    if (localStorage.getItem(NO_COUNT_KEY) === "1") return;
  } catch (error) {
    // Storage may be blocked; counting still respects the checks above.
  }
  var payload = JSON.stringify({ p: location.pathname, r: document.referrer });
  try {
    if (navigator.sendBeacon && navigator.sendBeacon("/api/hit", payload)) return;
  } catch (error) { /* fall through to fetch */ }
  try {
    fetch("/api/hit", { method: "POST", body: payload, keepalive: true, credentials: "omit" }).catch(function () {});
  } catch (error) { /* counting is best effort */ }
})();
