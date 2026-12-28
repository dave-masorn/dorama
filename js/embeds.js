/**
 * embeds.js — Detects and converts common video/cloud links into embeddable players.
 * Supports: Google Drive, YouTube, Bilibili, Dailymotion, Vimeo, OK.ru, direct HTML5 video,
 * and pre-formatted embed URLs. Always preserves the raw URL for opening in a new tab.
 */

(function (global) {
  'use strict';

  function extractIframeSrc(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!/<iframe\b/i.test(trimmed)) return null;

    // Try standalone src first, then common lazy-load attributes (data-src, data-wpfc-original-src, data-lazy-src)
    const attrs = ['src', 'data-src', 'data-wpfc-original-src', 'data-lazy-src'];
    for (let i = 0; i < attrs.length; i++) {
      const attr = attrs[i];
      const re = new RegExp('(?:^|\\s)' + attr + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
      const m = trimmed.match(re);
      if (m) {
        let candidate = (m[1] || m[2] || m[3] || '').trim().replace(/&amp;/gi, '&');
        if (candidate.startsWith('//')) {
          candidate = 'https:' + candidate;
        }
        if (candidate && candidate.toLowerCase() !== 'about:blank') {
          return candidate;
        }
      }
    }
    return null;
  }

  /**
   * Parses either a direct URL or an <iframe ...> HTML snippet.
   * @param {string} raw
   * @returns {{ url: string, fromIframe: boolean } | null}
   */
  function extractInput(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const iframeSrc = extractIframeSrc(trimmed);
    if (iframeSrc) {
      const parsed = parseUrl(iframeSrc);
      if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
        return { url: parsed.href, fromIframe: true };
      }
      return null;
    }

    const parsed = parseUrl(trimmed);
    if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname && parsed.hostname.includes('.')) {
      return { url: parsed.href, fromIframe: false };
    }
    return null;
  }

  function parseUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/<iframe\b/i.test(trimmed)) {
      const src = extractIframeSrc(trimmed);
      if (!src) return null;
      return parseUrl(src);
    }
    try {
      return new URL(trimmed);
    } catch {
      try {
        return new URL('https://' + trimmed);
      } catch {
        return null;
      }
    }
  }

  /**
   * Resolves a raw URL (or <iframe> snippet) into embed metadata.
   * @param {string} rawUrl
   * @param {{ forceEmbed?: boolean }} [options]
   * @returns {{
   *   rawUrl: string,
   *   provider: string,
   *   embeddable: boolean,
   *   embedType: 'iframe' | 'video' | 'hls' | 'none',
   *   embedUrl: string | null,
   *   note: string | null,
   *   fromIframe: boolean
   * }}
   */
  function resolveEmbed(rawUrl, options) {
    const opts = options || {};
    const extracted = extractInput(rawUrl);
    const fromIframe = Boolean(extracted && extracted.fromIframe);
    const forceEmbed = Boolean(opts.forceEmbed || fromIframe);
    const parsed = extracted ? parseUrl(extracted.url) : parseUrl(rawUrl);

    if (!parsed) {
      return {
        rawUrl: (rawUrl || '').trim(),
        provider: 'Link',
        embeddable: false,
        embedType: 'none',
        embedUrl: null,
        note: null,
        fromIframe: fromIframe,
      };
    }

    const normalizedRaw = parsed.href;
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const path = parsed.pathname;

    // 1. Google Drive
    // Formats:
    // - https://drive.google.com/file/d/<ID>/view?usp=sharing
    // - https://drive.google.com/file/d/<ID>/preview
    // - https://drive.google.com/open?id=<ID>
    // - https://drive.google.com/uc?id=<ID>&export=download
    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const fileMatch = path.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const idParam = parsed.searchParams.get('id');
      const fileId = fileMatch ? fileMatch[1] : idParam;
      if (fileId) {
        return {
          rawUrl: normalizedRaw,
          provider: 'Google Drive',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`,
          note: 'If Google Drive shows an access or quota warning, use Open in New Tab below.',
        };
      }
      return {
        rawUrl: normalizedRaw,
        provider: 'Google Drive',
        embeddable: false,
        embedType: 'none',
        embedUrl: null,
        note: 'Folder or unsupported Drive link — open in a new tab.',
      };
    }

    // 2. YouTube
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
      let videoId = null;
      if (host === 'youtu.be') {
        videoId = path.split('/').filter(Boolean)[0] || null;
      } else if (path.startsWith('/watch')) {
        videoId = parsed.searchParams.get('v');
      } else if (path.startsWith('/embed/') || path.startsWith('/shorts/') || path.startsWith('/live/')) {
        videoId = path.split('/').filter(Boolean)[1] || null;
      }
      if (videoId) {
        return {
          rawUrl: normalizedRaw,
          provider: 'YouTube',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?rel=0`,
          note: null,
        };
      }
    }

    // 3. Bilibili (bilibili.com supports player.bilibili.com iframe; bilibili.tv typically blocks iframes)
    if (host === 'bilibili.com' || host === 'm.bilibili.com' || host === 'player.bilibili.com') {
      if (host === 'player.bilibili.com') {
        return {
          rawUrl: normalizedRaw,
          provider: 'Bilibili',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: normalizedRaw,
          note: null,
        };
      }
      const bvMatch = path.match(/\/video\/(BV[a-zA-Z0-9]+)/i);
      const avMatch = path.match(/\/video\/av(\d+)/i);
      const pageParam = parsed.searchParams.get('p') || '1';
      if (bvMatch) {
        return {
          rawUrl: normalizedRaw,
          provider: 'Bilibili',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvMatch[1])}&page=${encodeURIComponent(pageParam)}&high_quality=1&danmaku=0`,
          note: null,
        };
      }
      if (avMatch) {
        return {
          rawUrl: normalizedRaw,
          provider: 'Bilibili',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://player.bilibili.com/player.html?aid=${encodeURIComponent(avMatch[1])}&page=${encodeURIComponent(pageParam)}&high_quality=1&danmaku=0`,
          note: null,
        };
      }
    }

    if (host === 'bilibili.tv') {
      return {
        rawUrl: normalizedRaw,
        provider: 'Bilibili.tv',
        embeddable: false,
        embedType: 'none',
        embedUrl: null,
        note: 'Bilibili.tv restricts embedded players — use Open in New Tab to watch.',
      };
    }

    // 4. Dailymotion
    if (host === 'dailymotion.com' || host === 'dai.ly' || host === 'geo.dailymotion.com') {
      let dmId = null;
      if (host === 'dai.ly') {
        dmId = path.split('/').filter(Boolean)[0] || null;
      } else {
        const m = path.match(/\/(?:embed\/)?video\/([a-zA-Z0-9]+)/);
        if (m) dmId = m[1];
      }
      if (dmId) {
        return {
          rawUrl: normalizedRaw,
          provider: 'Dailymotion',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(dmId)}`,
          note: null,
        };
      }
    }

    // 5. Vimeo
    if (host === 'vimeo.com' || host === 'player.vimeo.com') {
      const m = path.match(/\/(?:video\/)?(\d+)/);
      if (m) {
        return {
          rawUrl: normalizedRaw,
          provider: 'Vimeo',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://player.vimeo.com/video/${encodeURIComponent(m[1])}`,
          note: null,
        };
      }
    }

    // 6. OK.ru
    if (host === 'ok.ru' || host === 'm.ok.ru') {
      const m = path.match(/\/(?:video|videoembed)\/(\d+)/);
      if (m) {
        return {
          rawUrl: normalizedRaw,
          provider: 'OK.ru',
          embeddable: true,
          embedType: 'iframe',
          embedUrl: `https://ok.ru/videoembed/${encodeURIComponent(m[1])}`,
          note: null,
        };
      }
    }

    // 7. Direct HTML5 video files
    if (/\.(mp4|webm|ogg|ogv|mov)(\?.*)?$/i.test(path)) {
      return {
        rawUrl: normalizedRaw,
        provider: 'Direct Video',
        embeddable: true,
        embedType: 'video',
        embedUrl: normalizedRaw,
        note: null,
      };
    }

    // 7b. HLS (.m3u8) streams
    if (/\.m3u8(\?.*)?$/i.test(path)) {
      const hasTempToken = parsed.searchParams.has('expires') || parsed.searchParams.has('exp') || parsed.searchParams.has('token');
      return {
        rawUrl: normalizedRaw,
        provider: 'HLS Stream',
        embeddable: true,
        embedType: 'hls',
        embedUrl: normalizedRaw,
        note: hasTempToken
          ? 'HLS (.m3u8) stream — note: this URL has a temporary token/expiry and may stop playing once expired.'
          : 'HLS (.m3u8) stream.',
      };
    }

    // 7c. FPic embed (fpic.cc/embed/...)
    if (host === 'fpic.cc' && /\/embed\//i.test(path)) {
      return {
        rawUrl: normalizedRaw,
        provider: 'FPic',
        embeddable: true,
        embedType: 'iframe',
        embedUrl: normalizedRaw,
        note: 'FPic embed — install the fpic-ads userscript to remove ads.',
      };
    }

    // 8. Generic embed URLs or explicit <iframe> embeds
    if (forceEmbed || /\/(embed|videoembed|player)\//i.test(path)) {
      return {
        rawUrl: normalizedRaw,
        provider: forceEmbed ? ('iFrame · ' + host) : host,
        embeddable: true,
        embedType: 'iframe',
        embedUrl: normalizedRaw,
        note: forceEmbed ? 'Embedded from iFrame source.' : 'Embedded directly from source URL.',
        fromIframe: fromIframe,
      };
    }

    // Fallback: non-embeddable external link
    return {
      rawUrl: normalizedRaw,
      provider: host,
      embeddable: false,
      embedType: 'none',
      embedUrl: null,
      note: null,
      fromIframe: false,
    };
  }

  global.EmbedEngine = {
    resolveEmbed: resolveEmbed,
    extractInput: extractInput,
    parseUrl: parseUrl,
  };
})(window);
