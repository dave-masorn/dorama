// ==UserScript==
// @match https://fpic.cc/embed/*
// @match http://fpic.cc/embed/*
// ==/UserScript==
(function() {
  'use strict';

  // 1) Patch the embed config as soon as it is available.
  //    The fpic embed builds its config from a server-side token, so URL
  //    query parameters cannot disable the ads. Mutating window.pConf in
  //    the iframe's own context does.
  var configTimer = setInterval(function() {
    if (window.pConf) {
      clearInterval(configTimer);
      window.pConf.disableDirectAds = true;
      window.pConf.directAdsLink = '#';
      window.pConf.vastAds = null;
      if (window.jwp && window.jwp.config) {
        window.jwp.config.advertising = null;
      }
    }
  }, 500);

  // 2) Hide the ad DOM if it ever appears (#directAds / #iframeAds).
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

  var observer = new MutationObserver(function() {
    hideAdDom();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'src'] });
})();
