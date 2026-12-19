/**
 * app.js — Minimalist SPA for simD2Wlink (Drama to Watch Link)
 * Routes:
 *   #/                        → Drama Library (thumbnails, status filter, search)
 *   #/drama/:id               → Drama Detail & Episode List + Quick Paste Episode Link
 *   #/drama/:id/ep/:epId      → Episode Page (embedded player if supported + raw link to open in new tab)
 */

(function () {
  'use strict';

  const appEl = document.getElementById('app');
  const footerEl = document.getElementById('site-footer');
  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalPanel = document.getElementById('modal-panel');
  const toastRegion = document.getElementById('toast-region');
  const syncDot = document.getElementById('sync-dot');
  const syncLabel = document.getElementById('sync-label');
  const btnRefresh = document.getElementById('btn-refresh');
  const btnInstallPwa = document.getElementById('btn-install-pwa');
  const btnSyncSettings = document.getElementById('btn-sync-settings');
  const btnAddDrama = document.getElementById('btn-add-drama');

  const PAGE_SIZE = 15;

  const STATUS_META = {
    watching: { label: 'Watching', badgeClass: 'status-watching' },
    plan: { label: 'Plan to Watch', badgeClass: 'status-plan' },
    watched: { label: 'Watched', badgeClass: 'status-watched' },
  };

  let state = {
    data: { version: 1, updatedAt: '', dramas: [], shortcuts: [] },
    filter: 'all',
    search: '',
    page: 1,
    editingShortcuts: false,
    pendingSyncs: 0,
    lastSyncError: null,
    highlightEpId: null,
    activeServerByEp: {},
    webFrameByServer: {},
  };

  let activeHls = null;
  let hlsScriptPromise = null;
  let qrScriptPromise = null;

  function loadQrLib() {
    if (typeof window.qrcode === 'function') return Promise.resolve(window.qrcode);
    if (qrScriptPromise) return qrScriptPromise;
    qrScriptPromise = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
      script.async = true;
      script.onload = function () {
        if (typeof window.qrcode === 'function') resolve(window.qrcode);
        else reject(new Error('QR library failed to initialize'));
      };
      script.onerror = function () {
        qrScriptPromise = null;
        reject(new Error('Could not load QR generator library'));
      };
      document.head.appendChild(script);
    });
    return qrScriptPromise;
  }

  function encodePairPayload(cfg) {
    const json = JSON.stringify({
      o: cfg.owner,
      r: cfg.repo,
      b: cfg.branch || 'main',
      t: cfg.token,
    });
    const bytes = new TextEncoder().encode(json);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePairPayload(encoded) {
    if (!encoded) return null;
    try {
      let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (!parsed || !parsed.o || !parsed.r || !parsed.t) return null;
      return {
        owner: String(parsed.o).trim(),
        repo: String(parsed.r).trim(),
        branch: String(parsed.b || 'main').trim() || 'main',
        token: String(parsed.t).trim(),
      };
    } catch {
      return null;
    }
  }

  function buildPairUrl(cfg) {
    const base = window.location.origin + window.location.pathname + window.location.search;
    return base + '#/pair/' + encodePairPayload(cfg);
  }

  async function consumePairHash() {
    const hash = window.location.hash || '';
    const m = hash.match(/^#\/pair\/([A-Za-z0-9_-]+)/);
    if (!m) return false;

    const cfg = decodePairPayload(m[1]);
    const cleanUrl = window.location.pathname + window.location.search + '#/';
    try {
      window.history.replaceState(null, '', cleanUrl);
    } catch {
      window.location.hash = '#/';
    }

    if (!cfg) {
      showToast('Invalid Pair TV link', 'error');
      return false;
    }

    StorageEngine.saveConfig(cfg);
    state.lastSyncError = null;
    updateSyncIndicator();

    try {
      const loaded = await StorageEngine.loadData({ forceRemote: true });
      state.data = loaded.data;
      showToast('Paired with ' + cfg.owner + '/' + cfg.repo, 'success');
    } catch (err) {
      state.lastSyncError = err.message;
      updateSyncIndicator();
      showToast('Paired, but sync check failed: ' + err.message, 'error');
    }
    return true;
  }

  function destroyActiveHls() {
    if (activeHls) {
      try {
        activeHls.destroy();
      } catch {
        // ignore
      }
      activeHls = null;
    }
  }

  function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsScriptPromise) return hlsScriptPromise;
    hlsScriptPromise = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
      script.async = true;
      script.onload = function () {
        if (window.Hls) resolve(window.Hls);
        else reject(new Error('hls.js failed to initialize'));
      };
      script.onerror = function () {
        hlsScriptPromise = null;
        reject(new Error('Could not load HLS player library'));
      };
      document.head.appendChild(script);
    });
    return hlsScriptPromise;
  }

  function initHlsPlayer(videoEl, streamUrl, hintEl) {
    destroyActiveHls();
    if (!videoEl || !streamUrl) return;

    function setHintError(msg) {
      if (hintEl) {
        hintEl.textContent = msg;
        hintEl.style.color = 'var(--color-danger)';
      }
    }

    // Prefer native HLS (Safari, iOS, Smart TVs) — avoids CORS requirements when the host omits CORS headers
    if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = streamUrl;
      videoEl.addEventListener('error', function () {
        setHintError('Could not play HLS stream — the token may be expired or blocked by the host.');
      });
      return;
    }

    loadHlsJs()
      .then(function (Hls) {
        if (!document.body.contains(videoEl)) return;
        if (!Hls.isSupported()) {
          setHintError('Your browser does not support HLS (.m3u8) playback.');
          return;
        }
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
        });
        activeHls = hls;
        hls.loadSource(streamUrl);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.ERROR, function (_event, data) {
          if (!data || !data.fatal) return;
          const code = data.response && data.response.code;
          if (code === 401 || code === 403 || code === 410) {
            setHintError(`Stream rejected (HTTP ${code}) — token may be expired or domain-locked.`);
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            setHintError('Network/CORS error loading .m3u8 — host may block cross-origin playback or token expired.');
          } else {
            setHintError('Fatal HLS playback error.');
          }
          destroyActiveHls();
        });
      })
      .catch(function (err) {
        setHintError(err.message || 'Could not load HLS player.');
      });
  }

  // ---------- Helpers ----------

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHttpUrl(raw) {
    const extracted = EmbedEngine.extractInput(raw);
    return extracted ? extracted.url : '';
  }

  function parseLinkInput(raw) {
    return EmbedEngine.extractInput(raw);
  }

  function getMonogram(title) {
    const words = String(title || 'D').trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[1][0]).toUpperCase();
    }
    return String(title || 'D').trim().slice(0, 2).toUpperCase();
  }

  function showToast(message, type) {
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' is-' + type : '');
    el.textContent = message;
    toastRegion.appendChild(el);
    setTimeout(function () {
      el.remove();
    }, 3400);
  }

  function updateSyncIndicator() {
    const connected = StorageEngine.isGitHubConnected();
    if (state.pendingSyncs > 0) {
      syncDot.className = 'sync-dot is-syncing';
      syncLabel.textContent = 'Saving…';
    } else if (state.lastSyncError) {
      syncDot.className = 'sync-dot is-error';
      syncLabel.textContent = 'Sync Error';
    } else if (connected) {
      syncDot.className = 'sync-dot is-connected';
      syncLabel.textContent = 'Synced';
    } else {
      syncDot.className = 'sync-dot';
      syncLabel.textContent = 'Sync';
    }
  }

  function parseRoute() {
    const hash = (window.location.hash || '#/').replace(/^#/, '');
    const parts = hash.split('/').filter(Boolean);
    if (parts[0] === 'drama' && parts[1] && parts[2] === 'ep' && parts[3]) {
      return { view: 'episode', dramaId: decodeURIComponent(parts[1]), epId: decodeURIComponent(parts[3]) };
    }
    if (parts[0] === 'drama' && parts[1]) {
      return { view: 'drama', dramaId: decodeURIComponent(parts[1]) };
    }
    return { view: 'library' };
  }

  function navigate(hash) {
    if (window.location.hash === hash) {
      render();
    } else {
      window.location.hash = hash;
    }
  }

  function findDrama(id) {
    return state.data.dramas.find(function (d) { return d.id === id; }) || null;
  }

  function findEpisode(dramaId, epId) {
    const drama = findDrama(dramaId);
    if (!drama) return { drama: null, ep: null };
    const ep = (drama.episodes || []).find(function (e) { return e.id === epId; }) || null;
    return { drama: drama, ep: ep };
  }

  function getEpisodeServers(ep) {
    if (!ep) return [];
    if (Array.isArray(ep.servers) && ep.servers.length > 0) {
      return ep.servers;
    }
    if (ep.url) {
      return [{ id: 'srv-1', label: 'Server 1', url: ep.url }];
    }
    return [];
  }

  function sortEpisodes(episodes) {
    return episodes.slice().sort(function (a, b) {
      return (Number(a.number) || 0) - (Number(b.number) || 0);
    });
  }

  function isSeriesComplete(drama) {
    if (!drama) return false;
    if (drama.seriesStatus === 'completed') return true;
    if (drama.seriesStatus && drama.seriesStatus !== 'auto') return false;
    if (!drama.totalEpisodes || drama.totalEpisodes <= 0) return false;
    return (drama.episodes || []).length >= Number(drama.totalEpisodes);
  }

  function getSeriesStatusInfo(drama) {
    const mode = (drama && drama.seriesStatus) || 'auto';
    if (mode === 'abandoned') {
      return { key: 'abandoned', label: 'Abandoned', posterClass: 'poster-stopped', inlineClass: 'stopped-pill-inline' };
    }
    if (mode === 'discontinued') {
      return { key: 'discontinued', label: 'Discontinued', posterClass: 'poster-stopped', inlineClass: 'stopped-pill-inline' };
    }
    if (mode === 'on_hold') {
      return { key: 'on_hold', label: 'On Hold', posterClass: 'poster-hold', inlineClass: 'hold-pill-inline' };
    }
    if (isSeriesComplete(drama)) {
      return { key: 'completed', label: '✓ Complete', posterClass: 'poster-complete', inlineClass: 'complete-pill-inline' };
    }
    return { key: 'ongoing', label: 'On Going', posterClass: 'poster-ongoing', inlineClass: 'ongoing-pill-inline' };
  }

  function getNextEpisodeNumber(drama) {
    const eps = drama.episodes || [];
    if (eps.length === 0) return 1;

    // If totalEpisodes is set, pick the first missing integer slot in 1..totalEpisodes
    if (drama.totalEpisodes && drama.totalEpisodes > 0) {
      const existing = new Set(eps.map(function (e) { return Number(e.number); }));
      for (let i = 1; i <= drama.totalEpisodes; i++) {
        if (!existing.has(i)) return i;
      }
      return drama.totalEpisodes;
    }

    const maxNum = eps.reduce(function (max, ep) {
      const n = Number(ep.number) || 0;
      return n > max ? n : max;
    }, 0);
    return maxNum + 1;
  }

  function makeUniqueDramaSlug(title, excludeId) {
    const base = String(title || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || StorageEngine.generateId('drama');

    const taken = new Set(
      (state.data.dramas || [])
        .filter(function (d) { return d.id !== excludeId; })
        .map(function (d) { return d.id; })
    );

    if (!taken.has(base)) return base;
    let i = 2;
    while (taken.has(base + '-' + i)) i++;
    return base + '-' + i;
  }

  function makeUniqueEpisodeId(drama, epNumber, excludeEpId) {
    const base = String(epNumber).replace(/[^a-zA-Z0-9._-]+/g, '-') || StorageEngine.generateId('ep');
    const taken = new Set(
      (drama.episodes || [])
        .filter(function (e) { return e.id !== excludeEpId; })
        .map(function (e) { return e.id; })
    );
    if (!taken.has(base)) return base;
    let i = 2;
    while (taken.has(base + '-' + i)) i++;
    return base + '-' + i;
  }

  /**
   * Single source of truth for all state mutations.
   * Mutates live state.data directly, re-renders immediately, and pushes a snapshot
   * through the serialized GitHub queue without ever replacing state.data with stale clones.
   */
  async function applyMutation(mutatorFn, commitMessage, options) {
    const opts = options || {};
    const changed = mutatorFn(state.data);
    if (changed === false) return false;

    state.data.updatedAt = new Date().toISOString();

    if (opts.navigateTo) {
      navigate(opts.navigateTo);
    } else if (!opts.skipRender) {
      render({ preserveScroll: opts.preserveScroll !== false });
    }

    // Take an immutable snapshot for persistence so subsequent edits never mutate what's in flight
    const snapshot = StorageEngine.normalizeData(state.data);

    state.pendingSyncs += 1;
    state.lastSyncError = null;
    updateSyncIndicator();

    try {
      const res = await StorageEngine.saveData(snapshot, commitMessage);
      state.pendingSyncs = Math.max(0, state.pendingSyncs - 1);
      updateSyncIndicator();
      if (state.pendingSyncs === 0) {
        if (res.synced) {
          showToast(opts.successMessage || 'Saved & synced to GitHub', 'success');
        } else {
          showToast(opts.successMessage || 'Saved locally (connect Sync for TV)', 'success');
        }
      }
      return true;
    } catch (err) {
      state.pendingSyncs = Math.max(0, state.pendingSyncs - 1);
      state.lastSyncError = err.message;
      updateSyncIndicator();
      showToast('Saved locally — GitHub sync failed: ' + err.message, 'error');
      return false;
    }
  }

  // ---------- Modal Helpers ----------

  function openModal(html, onReady) {
    modalPanel.innerHTML = html;
    modalBackdrop.hidden = false;
    document.body.style.overflow = 'hidden';
    if (typeof onReady === 'function') onReady(modalPanel);
    const firstInput = modalPanel.querySelector('input, select, textarea, button');
    if (firstInput) firstInput.focus();
  }

  function closeModal() {
    modalBackdrop.hidden = true;
    modalPanel.innerHTML = '';
    document.body.style.overflow = '';
  }

  modalBackdrop.addEventListener('click', function (e) {
    if (e.target === modalBackdrop) closeModal();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modalBackdrop.hidden) {
      closeModal();
    }
  });

  // ---------- Render: Library View ----------

  function parseSeriesTitle(title) {
    const raw = String(title || '').trim();
    // Standalone part numbers: "Drive 1", "Drive 2" → same series as "Drive"
    const partM = raw.match(/^(.+?)\s+(\d+)$/);
    if (partM && partM[1] && partM[2]) {
      return {
        seriesName: partM[1].trim(),
        seriesKey: partM[1].trim().toLowerCase(),
        seasonNumber: null,
        seasonLabel: '',
        hasSeason: false,
      };
    }
    const patterns = [
      /^(.+?)\s*\(\s*(?:SS|Season|S)\s*0*(\d+)\s*\)\s*$/i,
      /^(.+?)\s*(?:[-–:|]\s*)?\b(?:SS|Season|S)\s*0*(\d+)\s*$/i,
      /^(.+?)\s*\(\s*ปี\s*0*(\d+)\s*\)\s*$/,
      /^(.+?)\s+ปี\s*0*(\d+)\s*$/,
    ];
    for (let i = 0; i < patterns.length; i++) {
      const m = raw.match(patterns[i]);
      if (m && m[1] && m[2]) {
        const seriesName = m[1].replace(/[-–:|\s]+$/, '').trim();
        const seasonNumber = parseInt(m[2], 10);
        if (seriesName && !Number.isNaN(seasonNumber)) {
          return {
            seriesName: seriesName,
            seriesKey: seriesName.toLowerCase(),
            seasonNumber: seasonNumber,
            seasonLabel: 'SS ' + seasonNumber,
            hasSeason: true,
          };
        }
      }
    }
    return {
      seriesName: raw,
      seriesKey: raw.toLowerCase(),
      seasonNumber: null,
      seasonLabel: '',
      hasSeason: false,
    };
  }

  function getSeriesSeasons(drama, allDramas) {
    const parsed = parseSeriesTitle(drama.title);
    const list = (allDramas || state.data.dramas || []).filter(function (d) {
      return parseSeriesTitle(d.title).seriesKey === parsed.seriesKey;
    });
    return list
      .map(function (d) {
        return { drama: d, parsed: parseSeriesTitle(d.title) };
      })
      .sort(function (a, b) {
        const sa = a.parsed.seasonNumber != null ? a.parsed.seasonNumber : Number.MAX_SAFE_INTEGER;
        const sb = b.parsed.seasonNumber != null ? b.parsed.seasonNumber : Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return String(a.drama.title).localeCompare(String(b.drama.title));
      });
  }

  function buildSeriesGroups(filteredDramas) {
    const groupsMap = new Map();
    const groups = [];

    filteredDramas.forEach(function (d) {
      const parsed = parseSeriesTitle(d.title);
      let group = groupsMap.get(parsed.seriesKey);
      if (!group) {
        group = {
          seriesKey: parsed.seriesKey,
          seriesName: parsed.seriesName,
          items: [],
        };
        groupsMap.set(parsed.seriesKey, group);
        groups.push(group);
      }
      group.items.push({ drama: d, parsed: parsed });
    });

    return groups.map(function (g) {
      g.items.sort(function (a, b) {
        const sa = a.parsed.seasonNumber != null ? a.parsed.seasonNumber : Number.MAX_SAFE_INTEGER;
        const sb = b.parsed.seasonNumber != null ? b.parsed.seasonNumber : Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return String(a.drama.title).localeCompare(String(b.drama.title));
      });

      // Pick the best season to open: currently watching -> latest season
      const watchingItem = g.items.find(function (it) { return it.drama.status === 'watching'; });
      const primaryItem = watchingItem || g.items[g.items.length - 1];

      return {
        seriesKey: g.seriesKey,
        seriesName: g.seriesName,
        items: g.items,
        primaryDrama: primaryItem.drama,
        isMultiSeason: g.items.length > 1,
        seasonCount: g.items.length,
      };
    });
  }

  function renderPosterMarkup(drama, includeBadge) {
    const safeThumb = safeHttpUrl(drama.thumbnail);
    const statusInfo = STATUS_META[drama.status] || STATUS_META.watching;
    const seriesInfo = drama.type === 'movie'
      ? { key: 'movie', label: 'Movie', posterClass: 'poster-stopped', inlineClass: 'stopped-pill-inline' }
      : getSeriesStatusInfo(drama);
    const badgeHtml = includeBadge
      ? `<span class="status-badge poster-status ${statusInfo.badgeClass}">${escapeHtml(statusInfo.label)}</span>`
      : '';
    const seriesHtml = includeBadge
      ? `<span class="status-badge ${seriesInfo.posterClass}">${escapeHtml(seriesInfo.label)}</span>`
      : '';

    if (safeThumb) {
      return `
        <img
          src="${escapeHtml(safeThumb)}"
          alt="${escapeHtml(drama.title)}"
          class="poster-img"
          loading="lazy"
          onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
        />
        <div class="poster-fallback" style="display:none;">
          <span class="poster-monogram">${escapeHtml(getMonogram(drama.title))}</span>
          <span class="poster-fallback-title">${escapeHtml(drama.title)}</span>
        </div>
        ${badgeHtml}
        ${seriesHtml}
      `;
    }

    return `
      <div class="poster-fallback">
        <span class="poster-monogram">${escapeHtml(getMonogram(drama.title))}</span>
        <span class="poster-fallback-title">${escapeHtml(drama.title)}</span>
      </div>
      ${badgeHtml}
      ${seriesHtml}
    `;
  }

  function resolveExternalSite(rawUrl) {
    const safeUrl = safeHttpUrl(rawUrl);
    if (!safeUrl) return null;
    const parsed = EmbedEngine.parseUrl(safeUrl);
    const host = parsed ? parsed.hostname.replace(/^www\./i, '').toLowerCase() : '';

    // Auto-match against user's Quick Apps by hostname
    const shortcuts = state.data.shortcuts || [];
    const matched = shortcuts.find(function (sc) {
      const scParsed = EmbedEngine.parseUrl(sc.url);
      if (!scParsed) return false;
      const scHost = scParsed.hostname.replace(/^www\./i, '').toLowerCase();
      return scHost === host || host.endsWith('.' + scHost) || scHost.endsWith('.' + host);
    });

    if (matched) {
      const customIcon = safeHttpUrl(matched.icon);
      const favIcon = !customIcon ? getFaviconUrl(safeUrl) : '';
      return {
        url: safeUrl,
        name: matched.name,
        host: host,
        icon: customIcon || favIcon,
        isFavicon: !customIcon && Boolean(favIcon),
        matchedApp: true,
      };
    }

    const favIcon = getFaviconUrl(safeUrl);
    const cleanName = host ? host.split('.')[0].toUpperCase() : 'Website';
    return {
      url: safeUrl,
      name: cleanName,
      host: host,
      icon: favIcon,
      isFavicon: Boolean(favIcon),
      matchedApp: false,
    };
  }

  function renderLibrary() {
    const dramas = state.data.dramas || [];
    const counts = {
      all: dramas.length,
      watching: dramas.filter(function (d) { return d.status === 'watching'; }).length,
      plan: dramas.filter(function (d) { return d.status === 'plan'; }).length,
      watched: dramas.filter(function (d) { return d.status === 'watched'; }).length,
    };

    const q = state.search.trim().toLowerCase();
    const filtered = dramas.filter(function (d) {
      if (state.filter !== 'all' && d.status !== state.filter) return false;
      if (q && !d.title.toLowerCase().includes(q)) return false;
      return true;
    });

    const grouped = buildSeriesGroups(filtered);
    const totalFiltered = grouped.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;

    const startIdx = (state.page - 1) * PAGE_SIZE;
    const endIdx = Math.min(startIdx + PAGE_SIZE, totalFiltered);
    const pageItems = grouped.slice(startIdx, endIdx);

    const tabs = [
      { key: 'all', label: 'All' },
      { key: 'watching', label: 'Watching' },
      { key: 'plan', label: 'Plan to Watch' },
      { key: 'watched', label: 'Watched' },
    ];

    const tabsHtml = tabs
      .map(function (t) {
        const active = state.filter === t.key ? ' is-active' : '';
        return `<button type="button" class="tab-btn${active}" data-filter="${t.key}">${t.label} <span class="tab-count">${counts[t.key]}</span></button>`;
      })
      .join('');

    let gridHtml = '';
    let paginationHtml = '';

    if (totalFiltered === 0) {
      const emptyMsg = dramas.length === 0
        ? 'Add your first drama so you never lose an episode link when switching to your Smart TV.'
        : 'No dramas match your current filter or search.';
      gridHtml = `
        <div class="empty-state">
          <h2>${dramas.length === 0 ? 'Your watchlist is empty' : 'Nothing here'}</h2>
          <p>${emptyMsg}</p>
          ${dramas.length === 0 ? '<button type="button" class="btn btn-primary" id="empty-add-btn">Add First Drama</button>' : ''}
        </div>
      `;
    } else {
      gridHtml = '<div class="drama-grid">' + pageItems.map(function (group) {
        const d = group.primaryDrama;
        const isGroup = group.isMultiSeason;
        const cardTitle = isGroup ? group.seriesName : d.title;

        let progressText = '';
        let watchedText = '';
        let seasonBadgeHtml = '';

        if (isGroup) {
          const allMovies = group.items.every(function (it) { return it.drama.type === 'movie'; });
          if (allMovies) {
            progressText = `${group.items.length} parts`;
            watchedText = group.items.some(function (it) { return it.drama.status === 'watched'; }) ? 'Some done' : (d.year || '');
            seasonBadgeHtml = `<span class="season-count-badge">${group.items.length} parts</span>`;
          } else {
            const totalEps = group.items.reduce(function (sum, it) {
              return sum + (it.drama.episodes || []).length;
            }, 0);
            const totalWatched = group.items.reduce(function (sum, it) {
              return sum + (it.drama.episodes || []).filter(function (e) { return e.watched; }).length;
            }, 0);
            progressText = `${group.seasonCount} Seasons · ${totalEps} ep`;
            watchedText = totalWatched > 0 ? `${totalWatched} done` : (d.year || '');
            seasonBadgeHtml = `<span class="season-count-badge">${group.seasonCount} Seasons</span>`;
          }
        } else if (d.type === 'movie') {
          progressText = 'Movie';
          watchedText = d.year || '';
        } else {
          const epCount = (d.episodes || []).length;
          const watchedCount = (d.episodes || []).filter(function (e) { return e.watched; }).length;
          const extSite = d.externalUrl ? resolveExternalSite(d.externalUrl) : null;
          progressText = d.totalEpisodes
            ? `${epCount}/${d.totalEpisodes} ep`
            : (epCount === 0 && extSite ? `On ${extSite.name}` : `${epCount} ${epCount === 1 ? 'link' : 'links'}`);
          watchedText = watchedCount > 0 ? `${watchedCount} done` : (d.year || '');
        }

        return `
          <a href="#/drama/${encodeURIComponent(d.id)}" class="drama-card${isGroup ? ' is-series-group' : ''}">
            <div class="poster-frame">
              ${renderPosterMarkup(d, true)}
              ${seasonBadgeHtml}
            </div>
            <div class="drama-card-body">
              <div class="drama-card-title">${escapeHtml(cardTitle)}</div>
              <div class="drama-card-meta">
                <span>${escapeHtml(progressText)}</span>
                <span>${escapeHtml(watchedText)}</span>
              </div>
            </div>
          </a>
        `;
      }).join('') + '</div>';

      if (totalPages > 1) {
        let pageButtons = '';
        for (let p = 1; p <= totalPages; p++) {
          pageButtons += `<button type="button" class="page-btn${p === state.page ? ' is-active' : ''}" data-page="${p}" aria-label="Page ${p}"${p === state.page ? ' aria-current="page"' : ''}>${p}</button>`;
        }
        paginationHtml = `
          <nav class="pagination-bar" aria-label="Pagination">
            <span class="pagination-info">Showing ${startIdx + 1}–${endIdx} of ${totalFiltered} · Page ${state.page} of ${totalPages}</span>
            <div class="pagination-controls">
              <button type="button" class="page-btn" data-page="${state.page - 1}"${state.page <= 1 ? ' disabled' : ''}>← Prev</button>
              ${pageButtons}
              <button type="button" class="page-btn" data-page="${state.page + 1}"${state.page >= totalPages ? ' disabled' : ''}>Next →</button>
            </div>
          </nav>
        `;
      }
    }

    appEl.innerHTML = `
      <section class="library-toolbar" aria-label="Filter watchlist">
        <div class="filter-tabs" role="tablist">${tabsHtml}</div>
        <div class="search-wrap">
          <span class="search-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </span>
          <input
            type="search"
            id="library-search"
            class="search-input"
            placeholder="Filter dramas…"
            value="${escapeHtml(state.search)}"
            aria-label="Filter dramas"
          />
        </div>
      </section>
      ${gridHtml}
      ${paginationHtml}
    `;

    appEl.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.filter = btn.getAttribute('data-filter');
        state.page = 1;
        renderLibrary();
      });
    });

    appEl.querySelectorAll('[data-page]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const nextPage = Number(btn.getAttribute('data-page'));
        if (nextPage >= 1 && nextPage <= totalPages && nextPage !== state.page) {
          state.page = nextPage;
          renderLibrary();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    });

    const searchInput = document.getElementById('library-search');
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        state.search = searchInput.value;
        state.page = 1;
        renderLibrary();
        const freshInput = document.getElementById('library-search');
        if (freshInput) {
          freshInput.focus();
          freshInput.setSelectionRange(freshInput.value.length, freshInput.value.length);
        }
      });
    }

    const emptyAddBtn = document.getElementById('empty-add-btn');
    if (emptyAddBtn) {
      emptyAddBtn.addEventListener('click', function () {
        openDramaModal(null);
      });
    }
  }

  // ---------- Render: Drama Detail View ----------

  function renderDramaDetail(dramaId) {
    const drama = findDrama(dramaId);
    if (!drama) {
      appEl.innerHTML = `
        <div class="empty-state">
          <h2>Drama not found</h2>
          <p>This drama may have been deleted or the link is outdated.</p>
          <a href="#/" class="btn btn-secondary">Back to Watchlist</a>
        </div>
      `;
      return;
    }

    const isMovie = drama.type === 'movie';
    const episodes = sortEpisodes(drama.episodes || []);
    const nextEpNum = getNextEpisodeNumber(drama);
    const completed = isSeriesComplete(drama);
    const seriesInfo = isMovie
      ? { key: 'movie', label: 'Movie', posterClass: 'poster-stopped', inlineClass: 'stopped-pill-inline' }
      : getSeriesStatusInfo(drama);
    const seriesMode = drama.seriesStatus || 'auto';
    const extSite = drama.externalUrl ? resolveExternalSite(drama.externalUrl) : null;
    const isExternalOnly = Boolean(extSite && episodes.length === 0);
    const maxAttr = drama.totalEpisodes ? ` max="${escapeHtml(drama.totalEpisodes)}"` : '';
    const highlightId = state.highlightEpId;
    state.highlightEpId = null;

    const seriesSeasons = getSeriesSeasons(drama);
    const parsedCurrent = parseSeriesTitle(drama.title);
    let seasonSwitcherHtml = '';
    if (seriesSeasons.length > 1) {
      const seasonTabsHtml = seriesSeasons.map(function (item) {
        const sDrama = item.drama;
        const isActive = sDrama.id === drama.id;
        const label = item.parsed.seasonLabel || sDrama.title;
        const epLen = (sDrama.episodes || []).length;
        const sMeta = sDrama.status === 'watched' ? '✓' : (epLen > 0 ? `${epLen} ep` : '');
        return `
          <a
            href="#/drama/${encodeURIComponent(sDrama.id)}"
            class="season-tab${isActive ? ' is-active' : ''}"
            ${isActive ? 'aria-current="page"' : ''}
          >
            <span class="season-tab-label">${escapeHtml(label)}</span>
            ${sMeta ? `<span class="season-tab-meta">${escapeHtml(sMeta)}</span>` : ''}
          </a>
        `;
      }).join('');

      seasonSwitcherHtml = `
        <nav class="season-switcher" aria-label="Seasons for ${escapeHtml(parsedCurrent.seriesName)}">
          <span class="season-switcher-label">${escapeHtml(parsedCurrent.seriesName)}</span>
          <div class="season-switcher-tabs">
            ${seasonTabsHtml}
            ${isMovie ? '' : '<button type="button" class="season-tab season-tab-add" id="btn-add-season" title="Add another season">+ Season</button>'}
          </div>
        </nav>
      `;
    }

    let externalBannerHtml = '';
    if (extSite) {
      const iconInner = extSite.icon
        ? `<img src="${escapeHtml(extSite.icon)}" alt="${escapeHtml(extSite.name)}" class="${extSite.isFavicon ? 'is-favicon' : ''}" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" /><span class="watch-external-monogram" style="display:none;">${escapeHtml(getMonogram(extSite.name))}</span>`
        : `<span class="watch-external-monogram">${escapeHtml(getMonogram(extSite.name))}</span>`;

      externalBannerHtml = `
        <a href="${escapeHtml(extSite.url)}" target="_blank" rel="noopener noreferrer" class="watch-external-banner">
          <div class="watch-external-left">
            <div class="watch-external-icon">${iconInner}</div>
            <div class="watch-external-copy">
              <span class="watch-external-title">Watch on ${escapeHtml(extSite.name)}</span>
              <span class="watch-external-sub">${escapeHtml(extSite.host)} · Opens in new tab</span>
            </div>
          </div>
          <span class="watch-external-arrow" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </span>
        </a>
      `;
    }

    let movieLinkHtml = '';
    if (isMovie) {
      if (drama.url) {
        movieLinkHtml = `
          <section class="movie-link-box" aria-label="Movie link">
            <div class="raw-link-head">
              <span class="raw-link-label">Movie Link</span>
              <span class="provider-pill provider-external">Direct Link</span>
            </div>
            <div class="raw-url-box">${escapeHtml(drama.url)}</div>
            <div class="raw-link-actions">
              <a href="${escapeHtml(drama.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Open in New Tab</a>
            </div>
          </section>`;
      } else {
        movieLinkHtml = `
          <section class="quick-add-box" aria-label="Add movie link">
            <div class="quick-add-title">
              <span>Add Movie Link</span>
              <span id="movie-link-embed-hint" style="color: var(--color-ink-subtle); font-weight: 500;">Paste Google Drive, Bilibili, YouTube, URL, or &lt;iframe&gt;</span>
            </div>
            <form id="movie-link-form" class="quick-add-form" novalidate>
              <input
                type="text"
                id="movie-link-url"
                class="input"
                placeholder="Paste URL or <iframe> embed code..."
                aria-label="Movie link URL or iframe"
                autocomplete="off"
              />
              <button type="submit" id="movie-link-submit" class="btn btn-primary">Add Link</button>
            </form>
            <p id="movie-link-error" class="quick-add-error" hidden></p>
          </section>`;
      }
    }

    function renderEpisodeRow(ep) {
      const servers = getEpisodeServers(ep);
      const primarySrv = servers[0] || { url: ep.url, forceEmbed: false };
      const info = EmbedEngine.resolveEmbed(primarySrv.url, { forceEmbed: primarySrv.forceEmbed });
      const providerClass = info.embeddable ? 'provider-embed' : 'provider-external';
      const providerText = info.embeddable ? `${info.provider} · Embed` : `${info.provider} · Link`;
      const serverCountHtml = servers.length > 1
        ? `<span class="provider-pill provider-external">${servers.length} servers</span>`
        : '';
      const isNewClass = highlightId && ep.id === highlightId ? ' is-new' : '';

      return `
        <div class="episode-row${ep.watched ? ' is-watched' : ''}${isNewClass}" data-ep-row="${escapeHtml(ep.id)}">
          <a href="#/drama/${encodeURIComponent(drama.id)}/ep/${encodeURIComponent(ep.id)}" class="episode-link-main">
            <span class="ep-num-pill">EP ${escapeHtml(ep.number)}</span>
            <div class="ep-text">
              <span class="ep-title">${escapeHtml(ep.title)}</span>
              <div class="ep-sub">
                <span class="provider-pill ${providerClass}">${escapeHtml(providerText)}</span>
                ${serverCountHtml}
                ${ep.note ? `<span>${escapeHtml(ep.note)}</span>` : ''}
              </div>
            </div>
          </a>
          <div class="episode-row-actions">
            <button
              type="button"
              class="icon-btn${ep.watched ? ' is-active' : ''}"
              data-action="toggle-watched"
              data-ep-id="${escapeHtml(ep.id)}"
              title="${ep.watched ? 'Mark as unwatched' : 'Mark as watched'}"
              aria-label="${ep.watched ? 'Mark as unwatched' : 'Mark as watched'}"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
            </button>
            <button
              type="button"
              class="icon-btn"
              data-action="edit-ep"
              data-ep-id="${escapeHtml(ep.id)}"
              title="Edit episode"
              aria-label="Edit episode"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </button>
            <button
              type="button"
              class="icon-btn is-danger"
              data-action="delete-ep"
              data-ep-id="${escapeHtml(ep.id)}"
              title="Delete episode"
              aria-label="Delete episode"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
            </button>
          </div>
        </div>
      `;
    }

    const unwatchedEpisodes = episodes.filter(function (ep) { return !ep.watched; });
    const watchedEpisodes = episodes.filter(function (ep) { return Boolean(ep.watched); });

    const episodesHtml = episodes.length === 0
      ? `
        <div class="empty-state">
          <h2>No episode links yet</h2>
          <p>Paste a Google Drive, Bilibili, YouTube, or any episode URL above to add your first episode.</p>
        </div>
      `
      : '<div class="episode-list">' +
          unwatchedEpisodes.map(renderEpisodeRow).join('') +
          (watchedEpisodes.length > 0
            ? `<div class="episode-section-divider" role="separator" aria-label="Watched episodes"><span class="episode-section-divider-label">Watched (${watchedEpisodes.length})</span></div>` +
              watchedEpisodes.map(renderEpisodeRow).join('')
            : '') +
        '</div>';

    appEl.innerHTML = `
      <div class="back-bar">
        <a href="#/" class="back-link">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
          <span>All Dramas</span>
        </a>
      </div>

      ${seasonSwitcherHtml}

      <section class="drama-hero"${isExternalOnly ? ' style="border-bottom: none; margin-bottom: 0; padding-bottom: 0;"' : ''}>
        <div class="drama-hero-poster">
          ${renderPosterMarkup(drama, false)}
        </div>
        <div class="drama-hero-info">
          <h1 class="drama-hero-title">${escapeHtml(drama.title)}</h1>
          <div class="drama-hero-meta">
            ${drama.year ? `<span>${escapeHtml(drama.year)}</span>` : ''}
            ${isExternalOnly ? `<span>External · ${escapeHtml(extSite.name)}</span>` : (isMovie ? `<span>Movie · no episode links</span>` : `<span>${episodes.length}${drama.totalEpisodes ? ' / ' + drama.totalEpisodes : ''} episodes saved</span>`)}
            <span class="status-badge ${seriesInfo.inlineClass}">${escapeHtml(seriesInfo.label)}</span>
          </div>
          ${drama.notes ? `<p class="drama-notes">${escapeHtml(drama.notes)}</p>` : ''}
          <div class="drama-hero-actions">
            <select id="drama-status-select" class="status-select" aria-label="Watch status">
              <option value="watching"${drama.status === 'watching' ? ' selected' : ''}>Watching</option>
              <option value="plan"${drama.status === 'plan' ? ' selected' : ''}>Plan to Watch</option>
              <option value="watched"${drama.status === 'watched' ? ' selected' : ''}>Watched</option>
            </select>
            ${isMovie ? '' : `<select id="drama-series-status-select" class="status-select" aria-label="Series release status">
              <option value="auto"${seriesMode === 'auto' ? ' selected' : ''}>Series: Auto (${completed ? 'Complete' : 'On Going'})</option>
              <option value="on_hold"${seriesMode === 'on_hold' ? ' selected' : ''}>Series: On Hold</option>
              <option value="abandoned"${seriesMode === 'abandoned' ? ' selected' : ''}>Series: Abandoned</option>
              <option value="discontinued"${seriesMode === 'discontinued' ? ' selected' : ''}>Series: Discontinued</option>
              <option value="completed"${seriesMode === 'completed' ? ' selected' : ''}>Series: Completed</option>
            </select>`}
            <button type="button" class="btn btn-secondary btn-sm" id="btn-edit-drama">Edit Details</button>
            <button type="button" class="btn btn-danger btn-sm" id="btn-delete-drama">Delete</button>
          </div>
          ${externalBannerHtml}
        </div>
      </section>

      ${(isMovie || isExternalOnly) ? '' : (completed ? `
        <section class="complete-banner" aria-label="Series completed">
          <div class="complete-banner-text">
            <span class="complete-banner-title">✓ ${drama.totalEpisodes ? `All ${escapeHtml(drama.totalEpisodes)} of ${escapeHtml(drama.totalEpisodes)} episodes collected` : 'Series marked Complete'}</span>
            <span class="complete-banner-sub">${drama.totalEpisodes ? `This series is marked Complete. To add Episode ${Number(drama.totalEpisodes) + 1}, update Total Episodes in Edit Details first.` : 'Switch Series Status back to Auto (On Going) if more episodes become available.'}</span>
          </div>
          ${drama.totalEpisodes ? '<button type="button" class="btn btn-secondary btn-sm" id="btn-extend-total">Change Total Episodes</button>' : ''}
        </section>
      ` : `
        <section class="quick-add-box" aria-label="Quick add episode link">
          <div class="quick-add-title">
            <span>Add Episode Link</span>
            <span id="quick-embed-hint" style="color: var(--color-ink-subtle); font-weight: 500;">Paste Google Drive, Bilibili, YouTube, URL, or &lt;iframe&gt;</span>
          </div>
          <form id="quick-add-form" class="quick-add-form" novalidate>
            <input
              type="number"
              id="quick-ep-num"
              class="input"
              value="${nextEpNum}"
              min="1"${maxAttr}
              step="any"
              placeholder="Ep #"
              aria-label="Episode number"
              required
            />
            <input
              type="text"
              inputmode="url"
              id="quick-ep-url"
              class="input"
              placeholder="Paste URL or <iframe> embed code..."
              aria-label="Episode link URL or iframe"
              autocomplete="off"
              required
            />
            <button type="submit" id="quick-ep-submit" class="btn btn-primary">Add Episode</button>
          </form>
          <p id="quick-add-error" class="quick-add-error" hidden></p>
        </section>
      `)}

      ${(isMovie || isExternalOnly) ? '' : `
        <section aria-label="Episodes">
          <div class="episodes-header">
            <h2>Episodes (${episodes.length})</h2>
          </div>
          ${episodesHtml}
        </section>
      `}

      ${isMovie ? '<section class="movie-note-box" aria-label="Movie"><div class="quick-add-title"><span>Movie</span><span style="color: var(--color-ink-subtle); font-weight: 500;">This is a movie — no episode links.</span></div><p class="field-hint">Add sequels as separate entries, e.g. Drive 1, Drive 2, grouped under Drive.</p></section>' : ''}
      ${isMovie ? movieLinkHtml : ''}
    `;

    // Status change — always mutates live drama by ID
    const statusSelect = document.getElementById('drama-status-select');
    statusSelect.addEventListener('change', function () {
      const nextStatus = statusSelect.value;
      applyMutation(
        function () {
          const target = findDrama(dramaId);
          if (!target) return false;
          target.status = nextStatus;
          target.updatedAt = new Date().toISOString();
        },
        'Update status for ' + drama.title,
        { skipRender: true }
      );
    });

    // Series status change (Auto / On Hold / Abandoned / Discontinued / Completed)
    const seriesStatusSelect = document.getElementById('drama-series-status-select');
    if (seriesStatusSelect) {
      seriesStatusSelect.addEventListener('change', function () {
        const nextSeriesStatus = seriesStatusSelect.value;
        applyMutation(
          function () {
            const target = findDrama(dramaId);
            if (!target) return false;
            target.seriesStatus = nextSeriesStatus;
            target.updatedAt = new Date().toISOString();
          },
          'Update series status for ' + drama.title
        );
      });
    }

    // Edit & Delete Drama
    document.getElementById('btn-edit-drama').addEventListener('click', function () {
      openDramaModal(dramaId);
    });

    const addSeasonBtn = document.getElementById('btn-add-season');
    if (addSeasonBtn) {
      addSeasonBtn.addEventListener('click', function () {
        const maxSeason = seriesSeasons.reduce(function (max, item) {
          return item.parsed.seasonNumber != null && item.parsed.seasonNumber > max
            ? item.parsed.seasonNumber
            : max;
        }, 0);
        const nextSeason = maxSeason + 1;
        openDramaModal(null);
        const titleInput = document.getElementById('f-title');
        if (titleInput) {
          titleInput.value = `${parsedCurrent.seriesName} (SS ${nextSeason})`;
        }
      });
    }

    document.getElementById('btn-delete-drama').addEventListener('click', function () {
      const current = findDrama(dramaId);
      if (!current) return;
      if (!window.confirm('Delete "' + current.title + '" and all its episode links?')) return;
      applyMutation(
        function (data) {
          data.dramas = data.dramas.filter(function (d) { return d.id !== dramaId; });
        },
        'Delete drama: ' + current.title,
        { navigateTo: '#/' }
      );
    });

    // Extend Total Episodes shortcut (when series is complete)
    const extendBtn = document.getElementById('btn-extend-total');
    if (extendBtn) {
      extendBtn.addEventListener('click', function () {
        openDramaModal(dramaId, { focusField: 'f-total' });
      });
    }

    // Live embed detection hint & submit (only rendered when series has open episode slots)
    const quickForm = document.getElementById('quick-add-form');
    if (quickForm) {
      const quickUrlInput = document.getElementById('quick-ep-url');
      const quickNumInput = document.getElementById('quick-ep-num');
      const quickHint = document.getElementById('quick-embed-hint');
      const quickError = document.getElementById('quick-add-error');

      quickUrlInput.addEventListener('input', function () {
        quickError.hidden = true;
        quickError.textContent = '';
        const val = quickUrlInput.value.trim();
        if (!val) {
          quickHint.textContent = 'Paste Google Drive, Bilibili, YouTube, URL, or <iframe>';
          quickHint.style.color = 'var(--color-ink-subtle)';
          return;
        }
        const parsed = parseLinkInput(val);
        if (!parsed) {
          quickHint.textContent = 'Enter a valid URL or <iframe> embed code';
          quickHint.style.color = 'var(--color-danger)';
          return;
        }
        const info = EmbedEngine.resolveEmbed(parsed.url, { forceEmbed: parsed.fromIframe });
        if (info.embeddable) {
          quickHint.textContent = `Detected: ${info.provider} (embedded player)`;
          quickHint.style.color = 'var(--color-embed)';
        } else {
          quickHint.textContent = `Detected: ${info.provider} (raw link page)`;
          quickHint.style.color = 'var(--color-ink-muted)';
        }
      });

      quickNumInput.addEventListener('input', function () {
        quickError.hidden = true;
        quickError.textContent = '';
      });

      // Quick add episode submit — rigid validation + totalEpisodes guard + live mutation
      quickForm.addEventListener('submit', function (e) {
        e.preventDefault();
        const rawUrl = quickUrlInput.value.trim();
        const parsedInput = parseLinkInput(rawUrl);

        if (!rawUrl || !parsedInput) {
          quickError.textContent = 'Please paste a valid episode URL or <iframe> code.';
          quickError.hidden = false;
          quickUrlInput.focus();
          return;
        }

        const liveDrama = findDrama(dramaId);
        if (!liveDrama) return;

        const parsedNum = Number(quickNumInput.value);
        const epNumber = !isNaN(parsedNum) && quickNumInput.value !== '' ? parsedNum : getNextEpisodeNumber(liveDrama);

        if (liveDrama.totalEpisodes && liveDrama.totalEpisodes > 0) {
          if (epNumber > liveDrama.totalEpisodes) {
            quickError.textContent = `Episode ${epNumber} exceeds Total Episodes (${liveDrama.totalEpisodes}). Update Total Episodes in Edit Details first.`;
            quickError.hidden = false;
            quickNumInput.focus();
            return;
          }
          if ((liveDrama.episodes || []).length >= liveDrama.totalEpisodes) {
            quickError.textContent = `All ${liveDrama.totalEpisodes} episodes are already saved. Increase Total Episodes in Edit Details to add more.`;
            quickError.hidden = false;
            return;
          }
        }

        const newEpId = makeUniqueEpisodeId(liveDrama, epNumber, null);
        const newEp = {
          id: newEpId,
          number: epNumber,
          title: 'Episode ' + epNumber,
          url: parsedInput.url,
          servers: [
            {
              id: StorageEngine.generateId('srv'),
              label: 'Server 1',
              url: parsedInput.url,
              forceEmbed: parsedInput.fromIframe,
            },
          ],
          note: '',
          watched: false,
          addedAt: new Date().toISOString(),
        };

        state.highlightEpId = newEpId;

        applyMutation(
          function () {
            const target = findDrama(dramaId);
            if (!target) return false;
            target.episodes = target.episodes || [];
            target.episodes.push(newEp);
            target.updatedAt = new Date().toISOString();
          },
          `Add ${liveDrama.title} Ep ${epNumber}`,
          {
            preserveScroll: true,
            successMessage: `Episode ${epNumber} added & synced`,
          }
        );

        const freshUrlInput = document.getElementById('quick-ep-url');
        if (freshUrlInput) freshUrlInput.focus();
      });
    }

    // Movie link quick add (only rendered for movies)
    const movieLinkForm = document.getElementById('movie-link-form');
    if (movieLinkForm) {
      const movieUrlInput = document.getElementById('movie-link-url');
      const movieErrorEl = document.getElementById('movie-link-error');
      const movieHint = document.getElementById('movie-link-embed-hint');

      movieUrlInput.addEventListener('input', function () {
        movieErrorEl.hidden = true;
        movieErrorEl.textContent = '';
        const val = movieUrlInput.value.trim();
        if (!val) {
          movieHint.textContent = 'Paste Google Drive, Bilibili, YouTube, URL, or <iframe>';
          movieHint.style.color = 'var(--color-ink-subtle)';
          return;
        }
        const parsed = parseLinkInput(val);
        if (!parsed) {
          movieHint.textContent = 'Enter a valid URL or <iframe>';
          movieHint.style.color = 'var(--color-danger)';
          return;
        }
        const info = EmbedEngine.resolveEmbed(parsed.url, { forceEmbed: parsed.fromIframe });
        movieHint.textContent = info.embeddable
          ? `Detected: ${info.provider} (embedded player)`
          : `Detected: ${info.provider} (raw link page)`;
        movieHint.style.color = info.embeddable ? 'var(--color-embed)' : 'var(--color-ink-muted)';
      });

      movieLinkForm.addEventListener('submit', function (e) {
        e.preventDefault();
        const rawUrl = movieUrlInput.value.trim();
        const parsedInput = parseLinkInput(rawUrl);

        if (!rawUrl || !parsedInput) {
          movieErrorEl.textContent = 'Please paste a valid URL or <iframe> code.';
          movieErrorEl.hidden = false;
          return;
        }

        applyMutation(
          function () {
            const target = findDrama(dramaId);
            if (!target) return false;
            target.url = parsedInput.url;
            target.updatedAt = new Date().toISOString();
          },
          'Add movie link to ' + drama.title,
          { successMessage: 'Movie link added & synced' }
        );
      });
    }

    // Episode row action buttons — always look up live objects by ID
    appEl.querySelectorAll('[data-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const action = btn.getAttribute('data-action');
        const epId = btn.getAttribute('data-ep-id');
        const found = findEpisode(dramaId, epId);
        if (!found.drama || !found.ep) return;

        if (action === 'toggle-watched') {
          const nextWatched = !found.ep.watched;
          const epNum = found.ep.number;
          const dramaTitle = found.drama.title;
          applyMutation(
            function () {
              const live = findEpisode(dramaId, epId);
              if (!live.ep) return false;
              live.ep.watched = nextWatched;
              live.drama.updatedAt = new Date().toISOString();
            },
            `Mark ${dramaTitle} Ep ${epNum} ${nextWatched ? 'watched' : 'unwatched'}`
          );
        } else if (action === 'edit-ep') {
          openEpisodeModal(dramaId, epId);
        } else if (action === 'delete-ep') {
          if (!window.confirm('Remove "' + found.ep.title + '"?')) return;
          const epNum = found.ep.number;
          const dramaTitle = found.drama.title;
          applyMutation(
            function () {
              const live = findDrama(dramaId);
              if (!live) return false;
              live.episodes = (live.episodes || []).filter(function (item) { return item.id !== epId; });
              live.updatedAt = new Date().toISOString();
            },
            `Remove ${dramaTitle} Ep ${epNum}`
          );
        }
      });
    });
  }

  // ---------- Render: Episode Page (Player + Raw Link) ----------

  function renderEpisodePage(dramaId, epId) {
    destroyActiveHls();
    const drama = findDrama(dramaId);
    if (!drama) {
      renderDramaDetail(dramaId);
      return;
    }

    const episodes = sortEpisodes(drama.episodes || []);
    const epIndex = episodes.findIndex(function (e) { return e.id === epId; });
    if (epIndex === -1) {
      appEl.innerHTML = `
        <div class="empty-state">
          <h2>Episode not found</h2>
          <p>This episode link may have been removed.</p>
          <a href="#/drama/${encodeURIComponent(drama.id)}" class="btn btn-secondary">Back to ${escapeHtml(drama.title)}</a>
        </div>
      `;
      return;
    }

    const ep = episodes[epIndex];
    const prevEp = epIndex > 0 ? episodes[epIndex - 1] : null;
    const nextEp = epIndex < episodes.length - 1 ? episodes[epIndex + 1] : null;
    const servers = getEpisodeServers(ep);
    const epKey = drama.id + '::' + ep.id;
    let activeIdx = Number(state.activeServerByEp[epKey] || 0);
    if (activeIdx < 0 || activeIdx >= servers.length) activeIdx = 0;
    state.activeServerByEp[epKey] = activeIdx;

    const activeServer = servers[activeIdx] || { id: 'srv-1', label: 'Server 1', url: ep.url || '', forceEmbed: false };
    const embed = EmbedEngine.resolveEmbed(activeServer.url, { forceEmbed: activeServer.forceEmbed });
    const safeRawUrl = safeHttpUrl(embed.rawUrl || activeServer.url);
    const safeEmbedUrl = embed.embedUrl ? safeHttpUrl(embed.embedUrl) : '';
    const webFrameKey = epKey + '::' + activeIdx;
    const isWebFrameOpen = !embed.embeddable && Boolean(state.webFrameByServer[webFrameKey]);

    const serverTabsHtml = servers.map(function (srv, idx) {
      const srvEmbed = EmbedEngine.resolveEmbed(srv.url, { forceEmbed: srv.forceEmbed });
      const isActive = idx === activeIdx ? ' is-active' : '';
      return `
        <button type="button" class="server-tab${isActive}" data-server-idx="${idx}">
          <span>${escapeHtml(srv.label || ('Server ' + (idx + 1)))}</span>
          <span class="server-tab-provider">· ${escapeHtml(srvEmbed.provider)}</span>
        </button>
      `;
    }).join('');

    let playerHtml = '';
    if (embed.embeddable && safeEmbedUrl) {
      const refPolicy = embed.provider === 'YouTube' ? 'strict-origin-when-cross-origin' : 'no-referrer';
      let mediaEl = '';
      if (embed.embedType === 'video') {
        mediaEl = `<video controls playsinline preload="metadata" src="${escapeHtml(safeEmbedUrl)}"></video>`;
      } else if (embed.embedType === 'hls') {
        mediaEl = `<video id="hls-player" controls playsinline preload="metadata"></video>`;
      } else {
        mediaEl = `<iframe src="${escapeHtml(safeEmbedUrl)}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen scrolling="no" referrerpolicy="${refPolicy}" title="${escapeHtml(drama.title + ' - ' + ep.title + ' (' + activeServer.label + ')')}"></iframe>`;
      }

      playerHtml = `
        <section class="player-shell" aria-label="Embedded media player">
          <div class="player-aspect">
            ${mediaEl}
          </div>
          <div class="player-hint">
            <span id="player-hint-text">${escapeHtml(embed.note || ('Playing ' + activeServer.label + ' (' + embed.provider + ')'))}</span>
            ${safeRawUrl ? `<a href="${escapeHtml(safeRawUrl)}" target="_blank" rel="noopener noreferrer" style="color: var(--color-accent); font-weight: 600;">Not loading? Open directly ↗</a>` : ''}
          </div>
        </section>
      `;
    } else if (isWebFrameOpen && safeRawUrl) {
      playerHtml = `
        <section class="player-shell" aria-label="Embedded webpage frame">
          <div class="player-aspect is-webframe">
            <iframe src="${escapeHtml(safeRawUrl)}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="no-referrer" title="${escapeHtml(drama.title + ' - ' + ep.title + ' (Web Frame)')}"></iframe>
          </div>
          <div class="player-hint">
            <span>Web Frame — scroll to the player and tap fullscreen. Blank or blocked? Use Open in New Tab.</span>
            <button type="button" id="btn-close-webframe" class="btn btn-ghost btn-sm">Close Frame</button>
          </div>
        </section>
      `;
    }

    appEl.innerHTML = `
      <div class="back-bar">
        <a href="#/drama/${encodeURIComponent(drama.id)}" class="back-link">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
          <span>${escapeHtml(drama.title)}</span>
        </a>

        <div class="ep-page-nav">
          ${prevEp ? `<a href="#/drama/${encodeURIComponent(drama.id)}/ep/${encodeURIComponent(prevEp.id)}" class="btn btn-secondary btn-sm">← Ep ${escapeHtml(prevEp.number)}</a>` : ''}
          ${nextEp ? `<a href="#/drama/${encodeURIComponent(drama.id)}/ep/${encodeURIComponent(nextEp.id)}" class="btn btn-secondary btn-sm">Ep ${escapeHtml(nextEp.number)} →</a>` : ''}
        </div>
      </div>

      <div class="ep-page-head">
        <div class="ep-page-titles">
          <div class="ep-page-drama">${escapeHtml(drama.title)}</div>
          <h1 class="ep-page-heading">${escapeHtml(ep.title)}</h1>
        </div>
        <div class="ep-page-nav">
          <button type="button" id="btn-ep-watched" class="btn ${ep.watched ? 'btn-primary' : 'btn-secondary'} btn-sm">
            ${ep.watched ? '✓ Watched' : 'Mark Watched'}
          </button>
          <button type="button" id="btn-ep-edit" class="btn btn-ghost btn-sm">Edit</button>
        </div>
      </div>

      <section class="server-bar" aria-label="Episode servers">
        <span class="server-bar-label">Servers</span>
        ${serverTabsHtml}
        <button type="button" id="btn-add-server" class="server-add-btn">+ Add Server</button>
      </section>

      ${playerHtml}

      <section class="raw-link-card" aria-label="Episode source link">
        <div class="raw-link-head">
          <span class="raw-link-label">${escapeHtml(activeServer.label)} · Raw Link (${escapeHtml(embed.provider)})</span>
          <span class="provider-pill ${embed.embeddable ? 'provider-embed' : 'provider-external'}">
            ${embed.embeddable ? 'Embedded Player Available' : 'External Link'}
          </span>
        </div>

        ${safeRawUrl
          ? `<a href="${escapeHtml(safeRawUrl)}" target="_blank" rel="noopener noreferrer" class="raw-url-box">${escapeHtml(safeRawUrl)}</a>`
          : `<div class="raw-url-box">${escapeHtml(activeServer.url || 'Invalid URL')}</div>`
        }

        ${ep.note ? `<p class="ep-note-banner">${escapeHtml(ep.note)}</p>` : ''}
        ${!embed.embeddable && embed.note ? `<p class="ep-note-banner">${escapeHtml(embed.note)}</p>` : ''}

        <div class="raw-link-actions">
          ${safeRawUrl ? `
            <a href="${escapeHtml(safeRawUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-lg">
              <span>Open in New Tab</span>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            </a>
          ` : ''}
          <button type="button" id="btn-copy-url" class="btn btn-secondary btn-lg">Copy URL</button>
          ${!embed.embeddable && safeRawUrl ? `<button type="button" id="btn-toggle-webframe" class="btn btn-secondary btn-lg">${isWebFrameOpen ? 'Close Web Frame' : 'Try Web Frame'}</button>` : ''}
          ${servers.length > 1 ? `<button type="button" id="btn-remove-server" class="btn btn-danger btn-sm" style="margin-left: auto;">Remove ${escapeHtml(activeServer.label)}</button>` : ''}
        </div>
      </section>
    `;

    if (embed.embeddable && embed.embedType === 'hls' && safeEmbedUrl) {
      initHlsPlayer(
        document.getElementById('hls-player'),
        safeEmbedUrl,
        document.getElementById('player-hint-text')
      );
    }

    appEl.querySelectorAll('[data-server-idx]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeServerByEp[epKey] = Number(btn.getAttribute('data-server-idx')) || 0;
        renderEpisodePage(dramaId, epId);
      });
    });

    document.getElementById('btn-add-server').addEventListener('click', function () {
      openAddServerModal(dramaId, epId);
    });

    const removeServerBtn = document.getElementById('btn-remove-server');
    if (removeServerBtn) {
      removeServerBtn.addEventListener('click', function () {
        if (!window.confirm('Remove "' + activeServer.label + '" from ' + ep.title + '?')) return;
        const dramaTitle = drama.title;
        const epNum = ep.number;
        const removedLabel = activeServer.label;
        applyMutation(
          function () {
            const live = findEpisode(dramaId, epId);
            if (!live.ep) return false;
            const list = getEpisodeServers(live.ep).slice();
            if (list.length <= 1) return false;
            list.splice(activeIdx, 1);
            live.ep.servers = list;
            live.ep.url = list[0] ? list[0].url : '';
            live.drama.updatedAt = new Date().toISOString();
            state.activeServerByEp[epKey] = Math.max(0, activeIdx - 1);
          },
          `Remove ${removedLabel} from ${dramaTitle} Ep ${epNum}`
        );
      });
    }

    document.getElementById('btn-ep-watched').addEventListener('click', function () {
      const live = findEpisode(dramaId, epId);
      if (!live.ep) return;
      const nextWatched = !live.ep.watched;
      const epNum = live.ep.number;
      const dramaTitle = live.drama.title;
      applyMutation(
        function () {
          const target = findEpisode(dramaId, epId);
          if (!target.ep) return false;
          target.ep.watched = nextWatched;
          target.drama.updatedAt = new Date().toISOString();
        },
        `Mark ${dramaTitle} Ep ${epNum} ${nextWatched ? 'watched' : 'unwatched'}`
      );
    });

    document.getElementById('btn-ep-edit').addEventListener('click', function () {
      openEpisodeModal(dramaId, epId);
    });

    const toggleWebFrameBtn = document.getElementById('btn-toggle-webframe');
    if (toggleWebFrameBtn) {
      toggleWebFrameBtn.addEventListener('click', function () {
        state.webFrameByServer[webFrameKey] = !isWebFrameOpen;
        renderEpisodePage(dramaId, epId);
      });
    }

    const closeWebFrameBtn = document.getElementById('btn-close-webframe');
    if (closeWebFrameBtn) {
      closeWebFrameBtn.addEventListener('click', function () {
        state.webFrameByServer[webFrameKey] = false;
        renderEpisodePage(dramaId, epId);
      });
    }

    document.getElementById('btn-copy-url').addEventListener('click', async function () {
      try {
        await navigator.clipboard.writeText(safeRawUrl || activeServer.url);
        showToast('URL copied to clipboard', 'success');
      } catch {
        showToast('Could not copy automatically — select the URL above', 'error');
      }
    });
  }

  // ---------- Modals: Add / Edit Drama ----------

  function openDramaModal(existingDramaId, options) {
    const opts = options || {};
    const existingDrama = existingDramaId ? findDrama(existingDramaId) : null;
    const isEdit = Boolean(existingDrama);
    const d = existingDrama || {
      title: '',
      status: 'watching',
      type: 'series',
      seriesStatus: 'auto',
      thumbnail: '',
      externalUrl: '',
      url: '',
      year: '',
      totalEpisodes: '',
      notes: '',
    };

    const html = `
      <div class="modal-header">
        <h2 id="modal-title">${isEdit ? 'Edit Drama' : 'Add Drama'}</h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Close">✕</button>
      </div>
      <form id="drama-form" class="form-stack">
        <div class="field">
          <label for="f-title">Title *</label>
          <input type="text" id="f-title" class="input" required value="${escapeHtml(d.title)}" placeholder="e.g. Moving, Lovely Runner..." />
        </div>

        <div class="field">
          <label for="f-type">Type</label>
          <select id="f-type" class="select">
            <option value="series"${(d.type || 'series') === 'series' ? ' selected' : ''}>Series (with episodes)</option>
            <option value="movie"${(d.type || 'series') === 'movie' ? ' selected' : ''}>Movie (no episodes)</option>
          </select>
          <p class="field-hint" id="f-type-hint">Movies have no episode tracking. Sequels like &ldquo;Drive 1&rdquo;, &ldquo;Drive 2&rdquo; are added as separate movie entries.</p>
        </div>

        <div class="field">
          <label for="f-thumb">Thumbnail / Poster URL (optional)</label>
          <div class="thumb-preview-row">
            <div class="thumb-preview-box" id="f-thumb-preview">No img</div>
            <input type="text" inputmode="url" id="f-thumb" class="input" value="${escapeHtml(d.thumbnail)}" placeholder="https://image.tmdb.org/..." />
          </div>
          <p class="field-hint">Paste any direct poster image URL. Leave blank for a clean monogram card.</p>
        </div>

        <div id="f-type-row-series">
        <div class="field-row">
          <div class="field">
            <label for="f-status">Watch Status</label>
            <select id="f-status" class="select">
              <option value="watching"${d.status === 'watching' ? ' selected' : ''}>Watching</option>
              <option value="plan"${d.status === 'plan' ? ' selected' : ''}>Plan to Watch</option>
              <option value="watched"${d.status === 'watched' ? ' selected' : ''}>Watched</option>
            </select>
          </div>
          <div class="field">
            <label for="f-series-status">Series Status</label>
            <select id="f-series-status" class="select">
              <option value="auto"${(d.seriesStatus || 'auto') === 'auto' ? ' selected' : ''}>Auto (On Going / Complete)</option>
              <option value="on_hold"${d.seriesStatus === 'on_hold' ? ' selected' : ''}>On Hold</option>
              <option value="abandoned"${d.seriesStatus === 'abandoned' ? ' selected' : ''}>Abandoned</option>
              <option value="discontinued"${d.seriesStatus === 'discontinued' ? ' selected' : ''}>Discontinued</option>
              <option value="completed"${d.seriesStatus === 'completed' ? ' selected' : ''}>Completed</option>
            </select>
          </div>
        </div>
        </div>

        <div id="f-type-row-total">
        <div class="field-row">
          <div class="field">
            <label for="f-total">Total Episodes (optional)</label>
            <input type="number" id="f-total" class="input" min="1" value="${d.totalEpisodes || ''}" placeholder="16" />
          </div>
          <div class="field">
            <label for="f-year">Year (optional)</label>
            <input type="text" id="f-year" class="input" value="${escapeHtml(d.year)}" placeholder="2026" />
          </div>
        </div>
        </div>

        <div class="field">
          <label for="f-external-url">External Watch URL (optional)</label>
          <input type="text" inputmode="url" id="f-external-url" class="input" value="${escapeHtml(d.externalUrl || '')}" placeholder="https://123hd.../drama-page (creates a 'Watch on' banner)" autocomplete="off" />
          <p class="field-hint" id="f-external-hint">For series watched on another site. Automatically matches your Quick Apps icon &amp; name.</p>
        </div>

        <div class="field">
          <label for="f-url">Movie Link (URL) (optional)</label>
          <input type="text" inputmode="url" id="f-url" class="input" value="${escapeHtml(d.url || '')}" placeholder="https://drive.google.com/... (the movie's own link)" autocomplete="off" />
          <p class="field-hint" id="f-url-hint">For movies only: the movie's own link. Sequels like &ldquo;Drive 1&rdquo; are separate movie entries.</p>
        </div>

        <div class="field">
          <label for="f-notes">Short Note (optional)</label>
          <input type="text" id="f-notes" class="input" value="${escapeHtml(d.notes)}" placeholder="Subbed, K-drama..." />
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Add Drama'}</button>
        </div>
      </form>
    `;

    openModal(html, function () {
      document.getElementById('modal-close').addEventListener('click', closeModal);
      document.getElementById('modal-cancel').addEventListener('click', closeModal);

      const thumbInput = document.getElementById('f-thumb');
      const previewBox = document.getElementById('f-thumb-preview');
      const extUrlInput = document.getElementById('f-external-url');
      const extHint = document.getElementById('f-external-hint');

      function updateExtHint() {
        const val = extUrlInput.value.trim();
        if (!val) {
          extHint.textContent = 'For series watched on another site. Automatically matches your Quick Apps icon & name.';
          extHint.style.color = 'var(--color-ink-subtle)';
          return;
        }
        const site = resolveExternalSite(val);
        if (!site) {
          extHint.textContent = 'Enter a valid website URL (e.g. https://...)';
          extHint.style.color = 'var(--color-danger)';
          return;
        }
        extHint.textContent = site.matchedApp
          ? `Matched Quick App: Watch on ${site.name}`
          : `Will show banner: Watch on ${site.name} (${site.host})`;
        extHint.style.color = 'var(--color-accent)';
      }
      updateExtHint();
      extUrlInput.addEventListener('input', updateExtHint);

      function updatePreview() {
        const url = safeHttpUrl(thumbInput.value);
        if (url) {
          previewBox.innerHTML = `<img src="${escapeHtml(url)}" alt="Preview" onerror="this.parentElement.textContent='Error'" />`;
        } else {
          previewBox.textContent = 'No img';
        }
      }
      updatePreview();
      thumbInput.addEventListener('input', updatePreview);

      if (opts.focusField) {
        const focusEl = document.getElementById(opts.focusField);
        if (focusEl) {
          setTimeout(function () {
            focusEl.focus();
            if (typeof focusEl.select === 'function') focusEl.select();
          }, 0);
        }
      }

      function syncTypeFields() {
        const typeSelect = document.getElementById('f-type');
        const isMovie = typeSelect && typeSelect.value === 'movie';
        const rowSeries = document.getElementById('f-type-row-series');
        const rowTotal = document.getElementById('f-type-row-total');
        if (rowSeries) rowSeries.style.display = isMovie ? 'none' : '';
        if (rowTotal) rowTotal.style.display = isMovie ? 'none' : '';
      }
      const typeSelect = document.getElementById('f-type');
      if (typeSelect) {
        typeSelect.addEventListener('change', syncTypeFields);
      }
      syncTypeFields();

      document.getElementById('drama-form').addEventListener('submit', function (e) {
        e.preventDefault();
        const title = document.getElementById('f-title').value.trim();
        if (!title) return;

        const thumbRaw = document.getElementById('f-thumb').value.trim();
        const extRaw = document.getElementById('f-external-url').value.trim();
        const urlRaw = document.getElementById('f-url').value.trim();
        const payload = {
          title: title,
          type: document.getElementById('f-type').value || 'series',
          thumbnail: thumbRaw ? (safeHttpUrl(thumbRaw) || thumbRaw) : '',
          externalUrl: extRaw ? (safeHttpUrl(extRaw) || '') : '',
          url: urlRaw ? (safeHttpUrl(urlRaw) || urlRaw) : '',
          status: document.getElementById('f-status').value,
          seriesStatus: document.getElementById('f-type').value === 'movie' ? 'auto' : document.getElementById('f-series-status').value,
          totalEpisodes: (document.getElementById('f-type').value === 'movie' || !document.getElementById('f-total').value) ? null : Number(document.getElementById('f-total').value),
          year: document.getElementById('f-year').value.trim(),
          notes: document.getElementById('f-notes').value.trim(),
        };

        closeModal();

        if (isEdit) {
          const nextSlug = makeUniqueDramaSlug(title, existingDramaId);
          const route = parseRoute();
          const slugChanged = nextSlug !== existingDramaId;
          let redirectHash = null;
          if (slugChanged && route.dramaId === existingDramaId) {
            redirectHash = route.view === 'episode'
              ? `#/drama/${encodeURIComponent(nextSlug)}/ep/${encodeURIComponent(route.epId)}`
              : `#/drama/${encodeURIComponent(nextSlug)}`;
          }

          applyMutation(
            function () {
              const target = findDrama(existingDramaId);
              if (!target) return false;
              Object.assign(target, payload, {
                id: nextSlug,
                updatedAt: new Date().toISOString(),
              });
            },
            'Edit drama: ' + title,
            redirectHash ? { navigateTo: redirectHash } : undefined
          );
        } else {
          const newId = makeUniqueDramaSlug(title, null);
          const newDrama = Object.assign(
            {
              id: newId,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              episodes: [],
            },
            payload
          );
          state.page = 1;
          applyMutation(
            function (data) {
              data.dramas.unshift(newDrama);
            },
            'Add drama: ' + title,
            { navigateTo: '#/drama/' + encodeURIComponent(newId) }
          );
        }
      });
    });
  }

  // ---------- Modals: Quick Add Server (from Episode Page) ----------

  function openAddServerModal(dramaId, epId) {
    const found = findEpisode(dramaId, epId);
    if (!found.drama || !found.ep) return;
    const servers = getEpisodeServers(found.ep);
    const defaultLabel = 'Server ' + (servers.length + 1);

    const html = `
      <div class="modal-header">
        <h2 id="modal-title">Add Server · ${escapeHtml(found.ep.title)}</h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Close">✕</button>
      </div>
      <form id="add-server-form" class="form-stack" novalidate>
        <div class="field">
          <label for="srv-url">Server Link (URL or &lt;iframe&gt;) *</label>
          <input type="text" inputmode="url" id="srv-url" class="input" required placeholder="Paste URL or <iframe> embed code..." autocomplete="off" />
          <p class="field-hint" id="srv-detect-hint">Paste any mirror URL or &lt;iframe&gt; tag for this episode.</p>
        </div>

        <div class="field">
          <label for="srv-label">Server Name</label>
          <input type="text" id="srv-label" class="input" value="${escapeHtml(defaultLabel)}" placeholder="${escapeHtml(defaultLabel)}" />
        </div>

        <p id="srv-modal-error" class="quick-add-error" hidden></p>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Add Server</button>
        </div>
      </form>
    `;

    openModal(html, function () {
      document.getElementById('modal-close').addEventListener('click', closeModal);
      document.getElementById('modal-cancel').addEventListener('click', closeModal);

      const urlInput = document.getElementById('srv-url');
      const labelInput = document.getElementById('srv-label');
      const hintEl = document.getElementById('srv-detect-hint');
      const errEl = document.getElementById('srv-modal-error');

      urlInput.addEventListener('input', function () {
        errEl.hidden = true;
        const val = urlInput.value.trim();
        if (!val) {
          hintEl.textContent = 'Paste any mirror URL or <iframe> tag for this episode.';
          hintEl.style.color = 'var(--color-ink-subtle)';
          return;
        }
        const parsed = parseLinkInput(val);
        if (!parsed) {
          hintEl.textContent = 'Enter a valid URL or <iframe> embed code';
          hintEl.style.color = 'var(--color-danger)';
          return;
        }
        const info = EmbedEngine.resolveEmbed(parsed.url, { forceEmbed: parsed.fromIframe });
        hintEl.textContent = info.embeddable
          ? `Detected: ${info.provider} (embedded player)`
          : `Detected: ${info.provider} (raw link)`;
        hintEl.style.color = info.embeddable ? 'var(--color-embed)' : 'var(--color-ink-muted)';
      });

      document.getElementById('add-server-form').addEventListener('submit', function (e) {
        e.preventDefault();
        const parsed = parseLinkInput(urlInput.value.trim());
        if (!parsed) {
          errEl.textContent = 'Please paste a valid server URL or <iframe> code.';
          errEl.hidden = false;
          urlInput.focus();
          return;
        }

        const label = labelInput.value.trim() || defaultLabel;
        const epKey = dramaId + '::' + epId;
        const dramaTitle = found.drama.title;
        const epNum = found.ep.number;

        closeModal();
        applyMutation(
          function () {
            const live = findEpisode(dramaId, epId);
            if (!live.ep) return false;
            const list = getEpisodeServers(live.ep).slice();
            list.push({
              id: StorageEngine.generateId('srv'),
              label: label,
              url: parsed.url,
              forceEmbed: parsed.fromIframe,
            });
            live.ep.servers = list;
            live.ep.url = list[0].url;
            live.drama.updatedAt = new Date().toISOString();
            state.activeServerByEp[epKey] = list.length - 1;
          },
          `Add ${label} to ${dramaTitle} Ep ${epNum}`,
          { successMessage: `${label} added & synced` }
        );
      });
    });
  }

  // ---------- Modals: Edit Episode (with Multi-Server Management) ----------

  function openEpisodeModal(dramaId, epId) {
    const found = findEpisode(dramaId, epId);
    if (!found.drama || !found.ep) return;
    const ep = found.ep;
    let draftServers = getEpisodeServers(ep).map(function (s) {
      return { id: s.id, label: s.label, url: s.url, forceEmbed: Boolean(s.forceEmbed) };
    });
    if (draftServers.length === 0) {
      draftServers.push({ id: StorageEngine.generateId('srv'), label: 'Server 1', url: '', forceEmbed: false });
    }

    const html = `
      <div class="modal-header">
        <h2 id="modal-title">Edit Episode</h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Close">✕</button>
      </div>
      <form id="ep-form" class="form-stack" novalidate>
        <div class="field-row">
          <div class="field">
            <label for="ep-num">Episode Number *</label>
            <input type="number" id="ep-num" class="input" step="any" min="0" required value="${escapeHtml(ep.number)}" />
          </div>
          <div class="field">
            <label for="ep-title">Label *</label>
            <input type="text" id="ep-title" class="input" required value="${escapeHtml(ep.title)}" />
          </div>
        </div>

        <div class="field">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
            <label>Servers *</label>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-modal-add-srv">+ Add Server</button>
          </div>
          <div id="server-editor-list" class="server-editor-list"></div>
        </div>

        <div class="field">
          <label for="ep-note">Note (optional)</label>
          <input type="text" id="ep-note" class="input" value="${escapeHtml(ep.note)}" placeholder="e.g. 1080p Eng Sub, SRC link..." />
        </div>

        <p id="ep-modal-error" class="quick-add-error" hidden></p>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Episode</button>
        </div>
      </form>
    `;

    openModal(html, function () {
      document.getElementById('modal-close').addEventListener('click', closeModal);
      document.getElementById('modal-cancel').addEventListener('click', closeModal);

      const listEl = document.getElementById('server-editor-list');
      const errEl = document.getElementById('ep-modal-error');

      function syncDraftFromDom() {
        const rows = listEl.querySelectorAll('.server-editor-row');
        rows.forEach(function (row, idx) {
          if (draftServers[idx]) {
            draftServers[idx].label = row.querySelector('.server-label-input').value;
            draftServers[idx].url = row.querySelector('.server-url-input').value;
          }
        });
      }

      function renderServerRows() {
        listEl.innerHTML = draftServers.map(function (srv, idx) {
          return `
            <div class="server-editor-row" data-idx="${idx}">
              <input
                type="text"
                class="input server-label-input"
                value="${escapeHtml(srv.label)}"
                placeholder="Server ${idx + 1}"
                aria-label="Server ${idx + 1} label"
              />
              <input
                type="text"
                inputmode="url"
                class="input server-url-input"
                value="${escapeHtml(srv.url)}"
                placeholder="https://drive.google.com/..."
                aria-label="Server ${idx + 1} URL"
                required
              />
              <button
                type="button"
                class="icon-btn is-danger"
                data-remove-srv="${idx}"
                title="Remove server"
                aria-label="Remove server"
                ${draftServers.length <= 1 ? 'disabled style="opacity:0.3;cursor:not-allowed;"' : ''}
              >✕</button>
            </div>
          `;
        }).join('');

        listEl.querySelectorAll('[data-remove-srv]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            if (draftServers.length <= 1) return;
            syncDraftFromDom();
            const idx = Number(btn.getAttribute('data-remove-srv'));
            draftServers.splice(idx, 1);
            renderServerRows();
          });
        });
      }

      renderServerRows();

      document.getElementById('btn-modal-add-srv').addEventListener('click', function () {
        syncDraftFromDom();
        draftServers.push({
          id: StorageEngine.generateId('srv'),
          label: 'Server ' + (draftServers.length + 1),
          url: '',
        });
        renderServerRows();
        const urlInputs = listEl.querySelectorAll('.server-url-input');
        if (urlInputs.length > 0) urlInputs[urlInputs.length - 1].focus();
      });

      document.getElementById('ep-form').addEventListener('submit', function (e) {
        e.preventDefault();
        syncDraftFromDom();

        const cleanedServers = [];
        for (let i = 0; i < draftServers.length; i++) {
          const rawUrl = draftServers[i].url.trim();
          const parsed = parseLinkInput(rawUrl);
          if (!parsed) {
            errEl.textContent = `Please enter a valid URL or <iframe> for ${draftServers[i].label || ('Server ' + (i + 1))}.`;
            errEl.hidden = false;
            return;
          }
          cleanedServers.push({
            id: draftServers[i].id || StorageEngine.generateId('srv'),
            label: draftServers[i].label.trim() || ('Server ' + (i + 1)),
            url: parsed.url,
            forceEmbed: Boolean(parsed.fromIframe || draftServers[i].forceEmbed),
          });
        }

        const nextNum = Number(document.getElementById('ep-num').value);
        if (found.drama.totalEpisodes && found.drama.totalEpisodes > 0 && nextNum > found.drama.totalEpisodes) {
          errEl.textContent = `Episode ${nextNum} exceeds Total Episodes (${found.drama.totalEpisodes}). Update Total Episodes in Edit Details first.`;
          errEl.hidden = false;
          return;
        }
        const nextTitle = document.getElementById('ep-title').value.trim() || ('Episode ' + nextNum);
        const nextNote = document.getElementById('ep-note').value.trim();
        const dramaTitle = found.drama.title;

        closeModal();
        applyMutation(
          function () {
            const live = findEpisode(dramaId, epId);
            if (!live.ep) return false;
            live.ep.number = nextNum;
            live.ep.title = nextTitle;
            live.ep.servers = cleanedServers;
            live.ep.url = cleanedServers[0].url;
            live.ep.note = nextNote;
            live.drama.updatedAt = new Date().toISOString();
          },
          `Edit ${dramaTitle} Ep ${nextNum}`
        );
      });
    });
  }

  // ---------- Modals: GitHub Sync & Backup ----------

  function openSyncModal() {
    const cfg = StorageEngine.getConfig();
    const connected = StorageEngine.isGitHubConnected(cfg);

    const html = `
      <div class="modal-header">
        <h2 id="modal-title">GitHub Sync</h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Close">✕</button>
      </div>
      <form id="sync-form" class="form-stack">
        <p class="field-hint" style="color: var(--color-ink-muted); font-size: 13px;">
          Connect your phone or laptop so new dramas and episode links commit straight to <code>data/dramas.json</code>. Your Smart TV reads the site publicly — no token needed on the TV.
        </p>

        ${state.lastSyncError ? `<p class="quick-add-error">Last sync error: ${escapeHtml(state.lastSyncError)}</p>` : ''}

        <div class="field-row">
          <div class="field">
            <label for="gh-owner">GitHub Username</label>
            <input type="text" id="gh-owner" class="input" required value="${escapeHtml(cfg.owner)}" placeholder="dave-masorn" />
          </div>
          <div class="field">
            <label for="gh-repo">Repository Name</label>
            <input type="text" id="gh-repo" class="input" required value="${escapeHtml(cfg.repo)}" placeholder="dorama" />
          </div>
        </div>

        <div class="field-row">
          <div class="field">
            <label for="gh-branch">Branch</label>
            <input type="text" id="gh-branch" class="input" required value="${escapeHtml(cfg.branch)}" placeholder="main" />
          </div>
          <div class="field">
            <label for="gh-token">Personal Access Token</label>
            <input type="password" id="gh-token" class="input" required value="${escapeHtml(cfg.token)}" placeholder="github_pat_..." autocomplete="off" />
          </div>
        </div>

        <p class="field-hint">
          Create a Fine-Grained Token on GitHub scoped only to this repo with <strong>Contents: Read and write</strong>. Stored only in this browser's localStorage.
        </p>

        <div id="sync-status-msg" class="field-hint" style="min-height: 18px;"></div>

        <div class="modal-footer" style="margin-top: 8px;">
          ${connected ? '<button type="button" class="btn btn-danger btn-sm" id="btn-gh-disconnect" style="margin-right: auto;">Disconnect</button>' : ''}
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="btn-gh-save">Save &amp; Test</button>
        </div>

        ${connected ? `
          <div class="divider-row">
            <span class="field-hint">Pair TV / Device</span>
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-pair-link">Copy Pair Link</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-pair-qr">Show QR Code</button>
            </div>
          </div>
          <div id="pair-qr-box" class="pair-qr-box" hidden>
            <div id="pair-qr-svg" class="pair-qr-svg"></div>
            <p class="field-hint" style="text-align: center; margin: 0;">
              Generated locally in your browser (never sent to any server). Treat this link/QR like a password — opening it on another device saves Sync and clears the token from the URL bar immediately.
            </p>
          </div>
        ` : ''}

        <div class="divider-row">
          <span class="field-hint">Manual Backup</span>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-export-json">Export JSON</button>
            <label class="btn btn-secondary btn-sm" style="cursor: pointer;">
              Import JSON
              <input type="file" id="input-import-json" accept=".json,application/json" hidden />
            </label>
          </div>
        </div>
      </form>
    `;

    openModal(html, function () {
      document.getElementById('modal-close').addEventListener('click', closeModal);
      document.getElementById('modal-cancel').addEventListener('click', closeModal);

      const statusMsg = document.getElementById('sync-status-msg');

      const disconnectBtn = document.getElementById('btn-gh-disconnect');
      if (disconnectBtn) {
        disconnectBtn.addEventListener('click', function () {
          StorageEngine.clearConfig();
          state.lastSyncError = null;
          updateSyncIndicator();
          closeModal();
          showToast('Disconnected GitHub sync on this device');
        });
      }

      const copyPairBtn = document.getElementById('btn-copy-pair-link');
      if (copyPairBtn) {
        copyPairBtn.addEventListener('click', async function () {
          const currentCfg = StorageEngine.getConfig();
          if (!StorageEngine.isGitHubConnected(currentCfg)) return;
          const pairUrl = buildPairUrl(currentCfg);
          try {
            await navigator.clipboard.writeText(pairUrl);
            showToast('Pair link copied — open it on your TV or device', 'success');
          } catch {
            window.prompt('Copy this Pair TV link:', pairUrl);
          }
        });
      }

      const toggleQrBtn = document.getElementById('btn-toggle-pair-qr');
      const pairQrBox = document.getElementById('pair-qr-box');
      const pairQrSvg = document.getElementById('pair-qr-svg');
      if (toggleQrBtn && pairQrBox && pairQrSvg) {
        toggleQrBtn.addEventListener('click', async function () {
          if (!pairQrBox.hidden) {
            pairQrBox.hidden = true;
            toggleQrBtn.textContent = 'Show QR Code';
            return;
          }
          const currentCfg = StorageEngine.getConfig();
          if (!StorageEngine.isGitHubConnected(currentCfg)) return;
          toggleQrBtn.disabled = true;
          toggleQrBtn.textContent = 'Generating…';
          try {
            const qrcode = await loadQrLib();
            const qr = qrcode(0, 'L');
            qr.addData(buildPairUrl(currentCfg));
            qr.make();
            pairQrSvg.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
            pairQrBox.hidden = false;
            toggleQrBtn.textContent = 'Hide QR Code';
          } catch (err) {
            showToast(err.message || 'Could not generate QR code', 'error');
            toggleQrBtn.textContent = 'Show QR Code';
          } finally {
            toggleQrBtn.disabled = false;
          }
        });
      }

      document.getElementById('sync-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        const nextCfg = {
          owner: document.getElementById('gh-owner').value.trim(),
          repo: document.getElementById('gh-repo').value.trim(),
          branch: document.getElementById('gh-branch').value.trim() || 'main',
          token: document.getElementById('gh-token').value.trim(),
        };

        const saveBtn = document.getElementById('btn-gh-save');
        saveBtn.disabled = true;
        saveBtn.textContent = 'Testing…';
        statusMsg.textContent = '';

        try {
          const info = await StorageEngine.testConnection(nextCfg);
          StorageEngine.saveConfig(nextCfg);
          state.lastSyncError = null;
          updateSyncIndicator();

          const loaded = await StorageEngine.loadData({ forceRemote: true });
          state.data = loaded.data;
          closeModal();
          render();
          showToast('Connected to ' + info.fullName, 'success');
        } catch (err) {
          statusMsg.style.color = 'var(--color-danger)';
          statusMsg.textContent = 'Connection failed: ' + err.message;
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save & Test';
        }
      });

      document.getElementById('btn-export-json').addEventListener('click', function () {
        const blob = new Blob([JSON.stringify(state.data, null, 2) + '\n'], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'dramas.json';
        a.click();
        URL.revokeObjectURL(url);
        showToast('Exported dramas.json', 'success');
      });

      document.getElementById('input-import-json').addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function () {
          try {
            const parsed = JSON.parse(String(reader.result || '{}'));
            const normalized = StorageEngine.normalizeData(parsed);
            closeModal();
            applyMutation(
              function () {
                state.data = normalized;
              },
              'Import dramas.json'
            );
          } catch {
            showToast('Invalid JSON file', 'error');
          }
        };
        reader.readAsText(file);
      });
    });
  }

  // ---------- Smart TV App Dock Footer ----------

  function getFaviconUrl(rawUrl) {
    const parsed = EmbedEngine.parseUrl(rawUrl);
    if (!parsed || !parsed.hostname) return '';
    return 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(parsed.hostname) + '&sz=128';
  }

  function renderFooter() {
    if (!footerEl) return;
    const shortcuts = state.data.shortcuts || [];
    const isEditing = state.editingShortcuts;

    const tilesHtml = shortcuts.map(function (sc) {
      const safeUrl = safeHttpUrl(sc.url);
      const customIcon = safeHttpUrl(sc.icon);
      const faviconUrl = !customIcon ? getFaviconUrl(safeUrl) : '';
      const imgUrl = customIcon || faviconUrl;
      const isFavicon = !customIcon && Boolean(faviconUrl);

      const iconHtml = imgUrl
        ? `
          <img
            src="${escapeHtml(imgUrl)}"
            alt="${escapeHtml(sc.name)}"
            class="tv-app-icon${isFavicon ? ' is-favicon' : ''}"
            loading="lazy"
            onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
          />
          <span class="tv-app-monogram" style="display:none;">${escapeHtml(getMonogram(sc.name))}</span>
        `
        : `<span class="tv-app-monogram">${escapeHtml(getMonogram(sc.name))}</span>`;

      const editControlsHtml = isEditing
        ? `
          <div class="tv-app-edit-controls">
            <button type="button" class="tv-app-mini-btn" data-sc-edit="${escapeHtml(sc.id)}" title="Edit app" aria-label="Edit ${escapeHtml(sc.name)}">✎</button>
            <button type="button" class="tv-app-mini-btn is-danger" data-sc-delete="${escapeHtml(sc.id)}" title="Remove app" aria-label="Remove ${escapeHtml(sc.name)}">✕</button>
          </div>
        `
        : '';

      return `
        <div class="tv-app-item">
          ${editControlsHtml}
          <a href="${escapeHtml(safeUrl || '#')}" target="_blank" rel="noopener noreferrer" class="tv-app-link" title="${escapeHtml(sc.name)}">
            <div class="tv-app-tile">${iconHtml}</div>
            <span class="tv-app-name">${escapeHtml(sc.name)}</span>
          </a>
        </div>
      `;
    }).join('');

    footerEl.innerHTML = `
      <div class="footer-inner">
        <div class="footer-head">
          <span class="footer-title">Quick Apps</span>
          <div class="footer-actions">
            ${shortcuts.length > 0 ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-sc-edit">${isEditing ? 'Done' : 'Edit Apps'}</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" id="btn-footer-add-app">+ Add App</button>
          </div>
        </div>
        <div class="tv-app-dock">
          ${tilesHtml}
          <div class="tv-app-item">
            <button type="button" class="tv-app-add-btn" id="btn-dock-add-app" aria-label="Add website app">
              <div class="tv-app-add-tile">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              </div>
              <span class="tv-app-name">Add App</span>
            </button>
          </div>
        </div>
      </div>
    `;

    const addBtn1 = document.getElementById('btn-footer-add-app');
    const addBtn2 = document.getElementById('btn-dock-add-app');
    if (addBtn1) addBtn1.addEventListener('click', function () { openShortcutModal(null); });
    if (addBtn2) addBtn2.addEventListener('click', function () { openShortcutModal(null); });

    const toggleEditBtn = document.getElementById('btn-toggle-sc-edit');
    if (toggleEditBtn) {
      toggleEditBtn.addEventListener('click', function () {
        state.editingShortcuts = !state.editingShortcuts;
        renderFooter();
      });
    }

    footerEl.querySelectorAll('[data-sc-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openShortcutModal(btn.getAttribute('data-sc-edit'));
      });
    });

    footerEl.querySelectorAll('[data-sc-delete]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const scId = btn.getAttribute('data-sc-delete');
        const target = (state.data.shortcuts || []).find(function (s) { return s.id === scId; });
        if (!target) return;
        if (!window.confirm('Remove "' + target.name + '" from Quick Apps?')) return;
        applyMutation(
          function (data) {
            data.shortcuts = (data.shortcuts || []).filter(function (s) { return s.id !== scId; });
            if (data.shortcuts.length === 0) state.editingShortcuts = false;
          },
          'Remove quick app: ' + target.name,
          { preserveScroll: true }
        );
      });
    });
  }

  function openShortcutModal(existingId) {
    const existing = existingId
      ? (state.data.shortcuts || []).find(function (s) { return s.id === existingId; })
      : null;
    const isEdit = Boolean(existing);
    const sc = existing || { name: '', url: '', icon: '' };

    const html = `
      <div class="modal-header">
        <h2 id="modal-title">${isEdit ? 'Edit Quick App' : 'Add Quick App'}</h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Close">✕</button>
      </div>
      <form id="shortcut-form" class="form-stack" novalidate>
        <div class="field">
          <label for="sc-name">App / Site Name *</label>
          <input type="text" id="sc-name" class="input" required value="${escapeHtml(sc.name)}" placeholder="e.g. YouTube, Bilibili, Netflix..." />
        </div>

        <div class="field">
          <label for="sc-url">Website URL *</label>
          <input type="text" inputmode="url" id="sc-url" class="input" required value="${escapeHtml(sc.url)}" placeholder="https://www.youtube.com" autocomplete="off" />
        </div>

        <div class="field">
          <label for="sc-icon">Icon / Logo URL (optional)</label>
          <div class="thumb-preview-row">
            <div class="tv-app-tile" id="sc-icon-preview" style="width: 52px; height: 52px; border-radius: 12px; flex-shrink: 0;"></div>
            <input type="text" inputmode="url" id="sc-icon" class="input" value="${escapeHtml(sc.icon)}" placeholder="Leave blank to auto-fetch site icon" />
          </div>
          <p class="field-hint">Paste any square logo/icon image URL, or leave blank to use the website's icon automatically.</p>
        </div>

        <p id="sc-modal-error" class="quick-add-error" hidden></p>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save App' : 'Add App'}</button>
        </div>
      </form>
    `;

    openModal(html, function () {
      document.getElementById('modal-close').addEventListener('click', closeModal);
      document.getElementById('modal-cancel').addEventListener('click', closeModal);

      const nameInput = document.getElementById('sc-name');
      const urlInput = document.getElementById('sc-url');
      const iconInput = document.getElementById('sc-icon');
      const previewEl = document.getElementById('sc-icon-preview');
      const errEl = document.getElementById('sc-modal-error');

      function updateIconPreview() {
        const customIcon = safeHttpUrl(iconInput.value.trim());
        const siteUrl = safeHttpUrl(urlInput.value.trim());
        const autoFav = !customIcon && siteUrl ? getFaviconUrl(siteUrl) : '';
        const src = customIcon || autoFav;
        if (src) {
          previewEl.innerHTML = `<img src="${escapeHtml(src)}" alt="Preview" class="tv-app-icon${autoFav ? ' is-favicon' : ''}" style="${autoFav ? 'width:28px;height:28px;' : ''}" onerror="this.parentElement.innerHTML='<span class=\\'tv-app-monogram\\' style=\\'font-size:16px\\'>?</span>'" />`;
        } else {
          previewEl.innerHTML = `<span class="tv-app-monogram" style="font-size: 16px;">${escapeHtml(getMonogram(nameInput.value || 'A'))}</span>`;
        }
      }

      updateIconPreview();
      nameInput.addEventListener('input', updateIconPreview);
      urlInput.addEventListener('input', updateIconPreview);
      iconInput.addEventListener('input', updateIconPreview);

      document.getElementById('shortcut-form').addEventListener('submit', function (e) {
        e.preventDefault();
        const name = nameInput.value.trim();
        const url = safeHttpUrl(urlInput.value.trim());
        const iconRaw = iconInput.value.trim();
        const icon = iconRaw ? (safeHttpUrl(iconRaw) || iconRaw) : '';

        if (!name) {
          errEl.textContent = 'Please enter a name for the app.';
          errEl.hidden = false;
          nameInput.focus();
          return;
        }
        if (!url) {
          errEl.textContent = 'Please enter a valid website URL (e.g. https://...).';
          errEl.hidden = false;
          urlInput.focus();
          return;
        }

        closeModal();
        if (isEdit) {
          applyMutation(
            function (data) {
              const target = (data.shortcuts || []).find(function (s) { return s.id === existingId; });
              if (!target) return false;
              target.name = name;
              target.url = url;
              target.icon = icon;
            },
            'Edit quick app: ' + name,
            { preserveScroll: true }
          );
        } else {
          applyMutation(
            function (data) {
              data.shortcuts = data.shortcuts || [];
              data.shortcuts.push({
                id: StorageEngine.generateId('app'),
                name: name,
                url: url,
                icon: icon,
              });
            },
            'Add quick app: ' + name,
            { preserveScroll: true, successMessage: name + ' added to Quick Apps' }
          );
        }
      });
    });
  }

  // ---------- Router & Init ----------

  function render(options) {
    destroyActiveHls();
    const preserveScroll = options && options.preserveScroll;
    const scrollY = window.scrollY;
    const route = parseRoute();

    if (route.view === 'episode') {
      renderEpisodePage(route.dramaId, route.epId);
    } else if (route.view === 'drama') {
      renderDramaDetail(route.dramaId);
    } else {
      renderLibrary();
    }

    renderFooter();

    if (preserveScroll) {
      window.scrollTo({ top: scrollY, behavior: 'instant' });
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  btnAddDrama.addEventListener('click', function () {
    openDramaModal(null);
  });

  btnSyncSettings.addEventListener('click', function () {
    openSyncModal();
  });

  btnRefresh.addEventListener('click', async function () {
    if (state.pendingSyncs > 0) {
      showToast('Please wait — saving in progress…');
      return;
    }
    btnRefresh.disabled = true;
    try {
      const loaded = await StorageEngine.loadData({ forceRemote: true });
      state.data = loaded.data;
      render({ preserveScroll: true });
      showToast('Refreshed latest watchlist', 'success');
    } catch (err) {
      showToast('Refresh failed: ' + err.message, 'error');
    } finally {
      btnRefresh.disabled = false;
    }
  });

  window.addEventListener('hashchange', async function () {
    if (/^#\/pair\//.test(window.location.hash || '')) {
      await consumePairHash();
    }
    render({ preserveScroll: false });
  });

  function openInstallHelpModal() {
    const html = `
      <div class="modal-header">
        <h2 id="modal-title">Install DoRaMa432</h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="form-stack">
        <p class="field-hint" style="color: var(--color-ink-muted); font-size: 13.5px;">
          Your current browser does not show a one-click install prompt automatically. You can still pin or install DoRaMa432:
        </p>
        <div class="field">
          <label>Android TV / Google TV (.apk)</label>
          <p class="field-hint" style="margin-bottom: 8px;">Download and install the standalone TV app directly on your Android TV or Google TV:</p>
          <a href="downloads/DoRaMa432-TV.apk" download="DoRaMa432-TV.apk" class="btn btn-primary">Download DoRaMa432-TV.apk</a>
        </div>
        <div class="field">
          <label>Smart TV Browser (TV Bro / BrowseHere / Chrome)</label>
          <p class="field-hint">Open the browser menu (<strong>⋮</strong> or <strong>☰</strong>) and choose <strong>Add to Home screen</strong>, <strong>Install app</strong>, or <strong>Add shortcut / Pin</strong>.</p>
        </div>
        <div class="field">
          <label>iPhone / iPad (Safari)</label>
          <p class="field-hint">Tap the <strong>Share</strong> button and select <strong>Add to Home Screen</strong>.</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" id="modal-cancel">Got it</button>
        </div>
      </div>
    `;
    openModal(html, function () {
      document.getElementById('modal-close').addEventListener('click', closeModal);
      document.getElementById('modal-cancel').addEventListener('click', closeModal);
    });
  }

  function setupPwa() {
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(function () {
          // ignore registration failures on unsupported environments
        });
      });
    }

    let deferredInstallPrompt = null;
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

    if (btnInstallPwa && isStandalone) {
      btnInstallPwa.hidden = true;
    }

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (btnInstallPwa && !isStandalone) {
        btnInstallPwa.hidden = false;
      }
    });

    window.addEventListener('appinstalled', function () {
      deferredInstallPrompt = null;
      if (btnInstallPwa) btnInstallPwa.hidden = true;
      showToast('DoRaMa432 installed as an app', 'success');
    });

    if (btnInstallPwa) {
      btnInstallPwa.addEventListener('click', async function () {
        if (!deferredInstallPrompt) {
          openInstallHelpModal();
          return;
        }
        deferredInstallPrompt.prompt();
        try {
          const choice = await deferredInstallPrompt.userChoice;
          if (choice && choice.outcome === 'accepted') {
            btnInstallPwa.hidden = true;
          }
        } finally {
          deferredInstallPrompt = null;
        }
      });
    }
  }

  function setupTvRemoteNavigation() {
    function getFocusableElements() {
      const scope = !modalBackdrop.hidden ? modalPanel : document.body;
      const nodes = scope.querySelectorAll(
        'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      );
      return Array.prototype.filter.call(nodes, function (el) {
        if (el.closest('[hidden]')) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    }

    function findNextSpatialTarget(current, direction) {
      const candidates = getFocusableElements();
      if (candidates.length === 0) return null;
      if (!current || candidates.indexOf(current) === -1) {
        return candidates[0];
      }

      const curRect = current.getBoundingClientRect();
      const curX = curRect.left + curRect.width / 2;
      const curY = curRect.top + curRect.height / 2;

      let best = null;
      let bestScore = Infinity;

      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        if (el === current) continue;
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const dx = x - curX;
        const dy = y - curY;

        let valid = false;
        let primary = 0;
        let secondary = 0;

        if (direction === 'ArrowRight') {
          valid = dx > 8;
          primary = dx;
          secondary = Math.abs(dy);
        } else if (direction === 'ArrowLeft') {
          valid = dx < -8;
          primary = -dx;
          secondary = Math.abs(dy);
        } else if (direction === 'ArrowDown') {
          valid = dy > 8;
          primary = dy;
          secondary = Math.abs(dx);
        } else if (direction === 'ArrowUp') {
          valid = dy < -8;
          primary = -dy;
          secondary = Math.abs(dx);
        }

        if (!valid) continue;
        const score = primary + secondary * 2.2;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }
      return best;
    }

    document.addEventListener('keydown', function (e) {
      const active = document.activeElement;
      const tag = active ? active.tagName : '';
      const isEditingText = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape' || e.key === 'BrowserBack') {
        if (!modalBackdrop.hidden) {
          e.preventDefault();
          closeModal();
          return;
        }
        if (!isEditingText) {
          const route = parseRoute();
          if (route.view === 'episode') {
            e.preventDefault();
            navigate('#/drama/' + encodeURIComponent(route.dramaId));
          } else if (route.view === 'drama') {
            e.preventDefault();
            navigate('#/');
          }
        }
        return;
      }

      if (isEditingText || tag === 'VIDEO') return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;

      const next = findNextSpatialTarget(active, e.key);
      if (next) {
        e.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      }
    });
  }

  async function init() {
    setupPwa();
    setupTvRemoteNavigation();
    const paired = await consumePairHash();
    updateSyncIndicator();
    if (!paired) {
      try {
        const loaded = await StorageEngine.loadData();
        state.data = loaded.data;
        if (loaded.error) {
          showToast('Offline/local mode: ' + loaded.error, 'error');
        }
      } catch (err) {
        showToast('Loaded empty list: ' + err.message, 'error');
      }
    }
    render();
  }

  init();
})();
