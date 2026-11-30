/**
 * embeds.js — Detects and converts common video/cloud links into embeddable players.
 * Supports: Google Drive, YouTube, Bilibili, Dailymotion, Vimeo, OK.ru, direct HTML5 video,
 * and pre-formatted embed URLs. Always preserves the raw URL for opening in a new tab.
 */

(function (global) {
  'use strict';

  function parseUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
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
   * Resolves a raw URL into embed metadata.
   * @param {string} rawUrl
   * @returns {{
   *   rawUrl: string,
   *   provider: string,
   *   embeddable: boolean,
   *   embedType: 'iframe' | 'video' | 'none',
   *   embedUrl: string | null,
   *   note: string | null
   * }}
   */
  function resolveEmbed(rawUrl) {
    const parsed = parseUrl(rawUrl);
    if (!parsed) {
      return {
        rawUrl: (rawUrl || '').trim(),
        provider: 'Link',
        embeddable: false,
        embedType: 'none',
        embedUrl: null,
        note: null,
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

    // 8. Generic embed URLs (explicit /embed/ or /e/ or /preview paths from stream hosts)
    if (/\/(embed|videoembed|player)\//i.test(path)) {
      return {
        rawUrl: normalizedRaw,
        provider: host,
        embeddable: true,
        embedType: 'iframe',
        embedUrl: normalizedRaw,
        note: 'Embedded directly from source URL.',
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
    };
  }

  global.EmbedEngine = {
    resolveEmbed: resolveEmbed,
    parseUrl: parseUrl,
  };
})(window);
