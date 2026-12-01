/**
 * MAIN-world passive network observer for web.gc.com
 *
 * Clones JSON responses that your logged-in GameChanger browser session
 * already receives from *.gc.com endpoints (plays, events, rosters, lineups,
 * boxscores) and forwards them via window.postMessage to the isolated content
 * script. Never modifies requests, headers, or authentication tokens.
 */
(function () {
  'use strict';

  if (window.__gcPitchSyncHookInstalled) return;
  window.__gcPitchSyncHookInstalled = true;

  const MESSAGE_SOURCE = 'GC_PITCH_SYNC_NET';
  const RELEVANT_HOST = /\.gc\.com\b/i;
  const RELEVANT_PATH = /\/(plays|events|game-stream-processing|game-streams|game-summaries|games|players|roster|lineup|bats-starting-lineups|boxscore|stats|schedule|teams)\b/i;

  function isInterestingUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return RELEVANT_HOST.test(url) && RELEVANT_PATH.test(url);
  }

  function emitPayload(url, data) {
    try {
      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          url: String(url),
          capturedAt: new Date().toISOString(),
          data
        },
        window.location.origin
      );
    } catch (_) {
      // Ignore postMessage serialization edge cases
    }
  }

  // 1. Passive window.fetch observer
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (...args) {
      const requestInfo = args[0];
      const url = typeof requestInfo === 'string'
        ? requestInfo
        : (requestInfo && requestInfo.url) || '';

      const promise = originalFetch.apply(this, args);

      if (isInterestingUrl(url)) {
        promise
          .then((response) => {
            if (!response || !response.ok) return;
            const ct = response.headers && response.headers.get('content-type');
            if (ct && !ct.includes('json')) return;
            const len = Number(response.headers && response.headers.get('content-length') || 0);
            if (len > 2 * 1024 * 1024) return;
            response
              .clone()
              .json()
              .then((json) => emitPayload(url, json))
              .catch(() => {});
          })
          .catch(() => {});
      }

      return promise;
    };
  }

  // 2. Passive XMLHttpRequest observer
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__gcUrl = typeof url === 'string' ? url : '';
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const url = this.__gcUrl;
    if (isInterestingUrl(url)) {
      this.addEventListener('load', function () {
        if (this.status >= 200 && this.status < 300) {
          try {
            const ct = this.getResponseHeader('content-type') || '';
            if (ct.includes('json') || (this.responseText && /^[\s]*[\[{]/.test(this.responseText))) {
              const parsed = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
              emitPayload(url, parsed);
            }
          } catch (_) {
            // Non-JSON payload
          }
        }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
