// ==UserScript==
// @match https://fpic.cc/embed/*
// @match http://fpic.cc/embed/*
// @run-at document-start
// ==/UserScript==
(function() {
  'use strict';

  // Keys that enable ad injection in the fpic embed config.
  var AD_KEYS = ['showIframeAds', 'visitAdsOnplay'];

  // The embed's own code does `'schedule' in pConf.vastAds`, so vastAds
  // must stay an object (an empty one means: no ad schedule).
  function sanitizeConfig(v) {
    if (!v || typeof v !== 'object') return v;
    for (var i = 0; i < AD_KEYS.length; i++) delete v[AD_KEYS[i]];
    v.disableDirectAds = true;
    v.directAdsLink = '#';
    v.vastAds = {};
    return v;
  }

  // The config is assigned via `window.pConf = {...}` after it is fetched
  // (XHR), which happens right before the player is set up. Patching
  // window.pConf afterwards is too late, so intercept the assignment.
  try {
    Object.defineProperty(window, 'pConf', {
      configurable: true,
      get: function() { return window.__fpicPConf; },
      set: function(v) { window.__fpicPConf = sanitizeConfig(v); }
    });
  } catch (e) { /* non-fatal: fall back to the polling patch below */ }

  // Fallback: if window.pConf still shows ad keys (e.g. the defineProperty
  // was not applied), patch the object as soon as it appears.
  var configTimer = setInterval(function() {
    if (window.pConf) {
      clearInterval(configTimer);
      window.pConf.disableDirectAds = true;
      window.pConf.directAdsLink = '#';
      if (!window.pConf.vastAds || !('schedule' in window.pConf.vastAds)) {
        window.pConf.vastAds = {};
      }
    }
  }, 500);

  // Hide the ad DOM if it ever appears (#directAds / #iframeAds).
  function hideAdDom() {
    var directAds = document.getElementById('directAds');
    if (directAds) directAds.style.display = 'none';
    var iframeAds = document.getElementById('iframeAds');
    if (iframeAds) iframeAds.setAttribute('src', '');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hideAdDom);
  } else {
    hideAdDom();
  }

  function setupObserver() {
    if (window.__fpicAdsObserver) return;
    var observer = new MutationObserver(function() {
      hideAdDom();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'src'] });
    window.__fpicAdsObserver = observer;
  }

  if (document.documentElement) {
    setupObserver();
  } else {
    document.addEventListener('DOMContentLoaded', setupObserver);
  }
})();
