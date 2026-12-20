// Google Analytics 4 and the Google Ads tag, loaded only after the visitor clicks Accept.
// Nothing from Google is requested before consent, and nothing is requested at all
// if the browser sends Do Not Track or Global Privacy Control.
(function () {
  "use strict";
  var MEASUREMENT_ID = "G-MDVY6NF66N";
  var ADS_ID = "AW-18485838764";
  var KEY = "aicrazed-analytics";
  var banner = null;

  function stored() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }
  function store(value) {
    try { localStorage.setItem(KEY, value); } catch (e) { /* choice just won't persist */ }
  }
  function optedOutByBrowser() {
    return navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true;
  }

  function loadAnalytics() {
    if (window.__aicrazedAnalytics) return;
    window.__aicrazedAnalytics = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    var options = { allow_google_signals: false, allow_ad_personalization_signals: false };
    window.gtag("config", MEASUREMENT_ID, options);
    window.gtag("config", ADS_ID, { allow_ad_personalization_signals: false });
    var script = document.createElement("script");
    script.async = true;
    // Either ID loads the same library; each config call above fetches its own settings.
    script.src = "https://www.googletagmanager.com/gtag/js?id=" + ADS_ID;
    document.head.appendChild(script);
  }

  function clearAnalyticsCookies() {
    var host = location.hostname;
    var parts = host.split(".");
    var domains = [host, "." + host];
    if (parts.length > 2) domains.push("." + parts.slice(-2).join("."));
    else domains.push("." + host);
    document.cookie.split(";").forEach(function (cookie) {
      var name = cookie.split("=")[0].trim();
      var isGoogle = name === "_ga" || name.indexOf("_ga_") === 0 || name.indexOf("_gcl_") === 0 || name === "_gac";
    if (!isGoogle) return;
      domains.forEach(function (domain) {
        document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=" + domain;
      });
      document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    });
  }

  function closeBanner() {
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    banner = null;
  }

  function choose(value) {
    var wasGranted = stored() === "granted";
    store(value);
    closeBanner();
    if (value === "granted") {
      loadAnalytics();
    } else if (wasGranted || window.__aicrazedAnalytics) {
      clearAnalyticsCookies();
      location.reload();
    }
  }

  function button(label, value, extraClass) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "consent__btn " + extraClass;
    b.textContent = label;
    b.addEventListener("click", function () { choose(value); });
    return b;
  }

  function showBanner() {
    if (banner) return;
    banner = document.createElement("section");
    banner.className = "consent";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Cookie choices");
    var text = document.createElement("p");
    text.className = "consent__text";
    text.appendChild(document.createTextNode("May we use Google cookies to count visits and see which pages are useful? No advertising, and the site works the same if you decline. "));
    var link = document.createElement("a");
    link.href = "/privacy/";
    link.textContent = "Details";
    text.appendChild(link);
    var actions = document.createElement("div");
    actions.className = "consent__actions";
    actions.appendChild(button("Decline", "denied", "consent__btn--plain"));
    actions.appendChild(button("Accept", "granted", "consent__btn--main"));
    banner.appendChild(text);
    banner.appendChild(actions);
    document.body.appendChild(banner);
  }

  function init() {
    var reopen = document.getElementById("cookie-choices");
    if (reopen) {
      reopen.addEventListener("click", function () {
        if (optedOutByBrowser()) {
          window.alert("Your browser is sending Do Not Track or Global Privacy Control, so analytics stays off.");
          return;
        }
        showBanner();
      });
    }
    if (optedOutByBrowser()) return;
    var choice = stored();
    if (choice === "granted") loadAnalytics();
    else if (choice !== "denied") showBanner();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
