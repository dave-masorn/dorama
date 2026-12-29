// ==UserScript==
// @match https://fpic.cc/embed/*
// @match http://fpic.cc/embed/*
// ==/UserScript==
(function() {
  'use strict';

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
