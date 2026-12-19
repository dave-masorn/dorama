/**
 * storage.js — Rigid data persistence & serialized GitHub Contents API sync for simD2Wlink.
 *
 * Read flow (Smart TV friendly, zero login):
 *   1. If GitHub token is configured on this device, reads live from GitHub API.
 *   2. Otherwise, if hosted on GitHub Pages, tries public GitHub Contents API first (instant,
 *      no 60-second GitHub Pages rebuild delay), falling back to ./data/dramas.json.
 *   3. Falls back to localStorage draft when working locally without GitHub sync.
 *
 * Write flow (Phone / Laptop):
 *   1. Saves immediately and synchronously to localStorage.
 *   2. If GitHub token is configured, enqueues a serialized commit to GitHub Contents API.
 *      Rapid consecutive edits are coalesced into ordered commits so SHA conflicts never drop data.
 */

(function (global) {
  'use strict';

  const LOCAL_DATA_KEY = 'simd2w_local_data_v1';
  const GH_CONFIG_KEY = 'simd2w_gh_config_v1';
  const DEFAULT_FILE_PATH = 'data/dramas.json';

  let lastKnownSha = null;
  let pushInFlight = false;
  let queuedPush = null; // { data, commitMessage, resolvers: [] }

  function inferGitHubPagesRepo() {
    try {
      const host = window.location.hostname || '';
      if (host.endsWith('.github.io')) {
        const owner = host.replace(/\.github\.io$/i, '');
        const segs = (window.location.pathname || '').split('/').filter(Boolean);
        const repo = segs[0] || owner + '.github.io';
        return { owner, repo };
      }
    } catch {
      // ignore
    }
    return { owner: '', repo: '' };
  }

  function getConfig() {
    const inferred = inferGitHubPagesRepo();
    try {
      const raw = localStorage.getItem(GH_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          owner: parsed.owner || inferred.owner || '',
          repo: parsed.repo || inferred.repo || '',
          branch: parsed.branch || 'main',
          token: parsed.token || '',
          filePath: parsed.filePath || DEFAULT_FILE_PATH,
        };
      }
    } catch {
      // ignore
    }
    return {
      owner: inferred.owner,
      repo: inferred.repo,
      branch: 'main',
      token: '',
      filePath: DEFAULT_FILE_PATH,
    };
  }

  function saveConfig(cfg) {
    const clean = {
      owner: (cfg.owner || '').trim(),
      repo: (cfg.repo || '').trim(),
      branch: (cfg.branch || 'main').trim() || 'main',
      token: (cfg.token || '').trim(),
      filePath: (cfg.filePath || DEFAULT_FILE_PATH).trim() || DEFAULT_FILE_PATH,
    };
    localStorage.setItem(GH_CONFIG_KEY, JSON.stringify(clean));
    lastKnownSha = null;
    return clean;
  }

  function clearConfig() {
    localStorage.removeItem(GH_CONFIG_KEY);
    lastKnownSha = null;
  }

  function isGitHubConnected(cfg) {
    const c = cfg || getConfig();
    return Boolean(c.owner && c.repo && c.token);
  }

  function encodeUtf8Base64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  function decodeUtf8Base64(b64) {
    const cleaned = b64.replace(/\s+/g, '');
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + rand;
  }

  function normalizeData(data) {
    if (!data || typeof data !== 'object') {
      return {
        version: 1,
        updatedAt: new Date().toISOString(),
        dramas: [],
        shortcuts: [],
      };
    }
    const rawDramas = Array.isArray(data.dramas) ? data.dramas : [];
    const rawShortcuts = Array.isArray(data.shortcuts) ? data.shortcuts : [];
    return {
      version: data.version || 1,
      updatedAt: data.updatedAt || new Date().toISOString(),
      dramas: rawDramas.map(function (d) {
        const type = d.type === 'movie' ? 'movie' : 'series';
        const legacyMovieUrl = String(d.url || '').trim();

        const episodes = Array.isArray(d.episodes)
          ? d.episodes.map(function (ep, idx) {
              let servers = [];
              if (Array.isArray(ep.servers) && ep.servers.length > 0) {
                servers = ep.servers
                  .filter(function (s) { return s && s.url; })
                  .map(function (s, sIdx) {
                    return {
                      id: String(s.id || generateId('srv')),
                      label: String(s.label || ('Server ' + (sIdx + 1))),
                      url: String(s.url || '').trim(),
                      forceEmbed: Boolean(s.forceEmbed),
                    };
                  });
              }
              if (servers.length === 0 && ep.url) {
                servers = [
                  {
                    id: 'srv-1',
                    label: 'Server 1',
                    url: String(ep.url).trim(),
                  },
                ];
              }
              return {
                id: String(ep.id || generateId('ep')),
                number: ep.number !== undefined && ep.number !== null && ep.number !== '' ? Number(ep.number) : idx + 1,
                title: String(ep.title || 'Episode ' + (idx + 1)),
                url: servers[0] ? servers[0].url : String(ep.url || ''),
                servers: servers,
                note: String(ep.note || ''),
                watched: Boolean(ep.watched),
                addedAt: ep.addedAt || new Date().toISOString(),
              };
            })
          : [];

        // Migration: movies used to keep a single link in `url`. Move it into the
        // episode/link list so movies add links exactly like episodes do.
        if (type === 'movie' && legacyMovieUrl) {
          const alreadyLinked = episodes.some(function (ep) {
            if (ep.url === legacyMovieUrl) return true;
            return (ep.servers || []).some(function (s) { return s.url === legacyMovieUrl; });
          });
          if (!alreadyLinked) {
            const nextNumber = episodes.reduce(function (max, ep) {
              return Math.max(max, Number(ep.number) || 0);
            }, 0) + 1;
            episodes.push({
              id: generateId('ep'),
              number: nextNumber,
              title: 'Movie Link ' + nextNumber,
              url: legacyMovieUrl,
              servers: [
                {
                  id: generateId('srv'),
                  label: 'Server 1',
                  url: legacyMovieUrl,
                  forceEmbed: false,
                },
              ],
              note: '',
              watched: false,
              addedAt: new Date().toISOString(),
            });
          }
        }

        return {
          id: String(d.id || generateId('drama')),
          title: String(d.title || 'Untitled Drama'),
          status: ['watching', 'watched', 'plan'].includes(d.status) ? d.status : 'watching',
          type: type,
          seriesStatus: ['auto', 'on_hold', 'abandoned', 'discontinued', 'completed'].includes(d.seriesStatus) ? d.seriesStatus : 'auto',
          thumbnail: String(d.thumbnail || ''),
          externalUrl: String(d.externalUrl || '').trim(),
          url: '',
          year: String(d.year || ''),
          totalEpisodes: d.totalEpisodes ? Number(d.totalEpisodes) : null,
          notes: String(d.notes || ''),
          createdAt: d.createdAt || new Date().toISOString(),
          updatedAt: d.updatedAt || new Date().toISOString(),
          episodes: episodes,
        };
      }),
      shortcuts: rawShortcuts
        .filter(function (sc) { return sc && sc.url; })
        .map(function (sc) {
          return {
            id: String(sc.id || generateId('app')),
            name: String(sc.name || 'Link').trim(),
            url: String(sc.url || '').trim(),
            icon: String(sc.icon || '').trim(),
          };
        }),
    };
  }

  function readLocalData() {
    try {
      const raw = localStorage.getItem(LOCAL_DATA_KEY);
      if (!raw) return null;
      return normalizeData(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function writeLocalData(data) {
    try {
      localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(data));
    } catch {
      // ignore quota errors
    }
  }

  function buildAuthHeaders(token) {
    const headers = {
      Accept: 'application/vnd.github+json',
    };
    if (token) {
      headers.Authorization = 'Bearer ' + token;
    }
    return headers;
  }

  async function fetchFromGitHubApi(cfg, useAuth) {
    const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cfg.filePath}?ref=${encodeURIComponent(cfg.branch)}&t=${Date.now()}`;
    const res = await fetch(url, {
      headers: buildAuthHeaders(useAuth ? cfg.token : ''),
      cache: 'no-store',
    });

    if (res.status === 404) {
      if (useAuth) lastKnownSha = null;
      return null;
    }

    if (!res.ok) {
      const errBody = await res.json().catch(function () { return {}; });
      throw new Error(errBody.message || 'GitHub API error (' + res.status + ')');
    }

    const payload = await res.json();
    if (useAuth) {
      lastKnownSha = payload.sha || null;
    }
    const text = decodeUtf8Base64(payload.content || '');
    return normalizeData(JSON.parse(text));
  }

  async function fetchStaticJson() {
    const res = await fetch('./' + DEFAULT_FILE_PATH + '?t=' + Date.now(), {
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error('Could not load ' + DEFAULT_FILE_PATH + ' (' + res.status + ')');
    }
    const json = await res.json();
    return normalizeData(json);
  }

  async function loadData(options) {
    const forceRemote = options && options.forceRemote;
    const cfg = getConfig();
    const localData = readLocalData();

    // 1. Authenticated GitHub API (phone/laptop with token) — always live
    if (isGitHubConnected(cfg)) {
      try {
        const remote = await fetchFromGitHubApi(cfg, true);
        if (remote) {
          writeLocalData(remote);
          return { data: remote, source: 'github' };
        }
      } catch (err) {
        if (localData && !forceRemote) {
          return { data: localData, source: 'local-fallback', error: err.message };
        }
        throw err;
      }
    }

    // 2. Public GitHub API on GitHub Pages (Smart TV with zero login) — instant, skips 60s CDN lag
    if (cfg.owner && cfg.repo) {
      try {
        const publicRemote = await fetchFromGitHubApi(cfg, false);
        if (publicRemote) {
          if (!forceRemote && localData && localData.updatedAt > publicRemote.updatedAt) {
            return { data: localData, source: 'local' };
          }
          writeLocalData(publicRemote);
          return { data: publicRemote, source: 'github-public' };
        }
      } catch {
        // Fall through to static file (e.g., private repo or rate limit)
      }
    }

    // 3. Static data/dramas.json fallback (local dev server or GitHub Pages CDN)
    try {
      const staticData = await fetchStaticJson();
      if (!forceRemote && localData && localData.updatedAt > staticData.updatedAt) {
        return { data: localData, source: 'local' };
      }
      writeLocalData(staticData);
      return { data: staticData, source: 'static' };
    } catch {
      if (localData) {
        return { data: localData, source: 'local' };
      }
      const empty = normalizeData({ dramas: [] });
      writeLocalData(empty);
      return { data: empty, source: 'empty' };
    }
  }

  async function fetchCurrentSha(cfg) {
    const endpoint = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cfg.filePath}?ref=${encodeURIComponent(cfg.branch)}&t=${Date.now()}`;
    const res = await fetch(endpoint, {
      headers: buildAuthHeaders(cfg.token),
      cache: 'no-store',
    });
    if (res.ok) {
      const meta = await res.json();
      return meta.sha || null;
    }
    return null;
  }

  async function executeSinglePush(data, commitMessage) {
    const cfg = getConfig();
    if (!isGitHubConnected(cfg)) {
      return { synced: false, reason: 'not-configured' };
    }

    const endpoint = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cfg.filePath}`;
    const content = encodeUtf8Base64(JSON.stringify(data, null, 2) + '\n');

    async function attemptPut(sha) {
      const body = {
        message: commitMessage || 'Update drama watchlist',
        content: content,
        branch: cfg.branch,
      };
      if (sha) body.sha = sha;

      return fetch(endpoint, {
        method: 'PUT',
        headers: Object.assign(buildAuthHeaders(cfg.token), {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(body),
      });
    }

    if (!lastKnownSha) {
      try {
        lastKnownSha = await fetchCurrentSha(cfg);
      } catch {
        // creating file for the first time
      }
    }

    let res = await attemptPut(lastKnownSha);

    // Retry up to 2 times on SHA mismatch (409 Conflict or 422 Unprocessable Entity)
    for (let attempt = 0; attempt < 2 && (res.status === 409 || res.status === 422); attempt++) {
      try {
        lastKnownSha = await fetchCurrentSha(cfg);
      } catch {
        break;
      }
      res = await attemptPut(lastKnownSha);
    }

    if (!res.ok) {
      const errBody = await res.json().catch(function () { return {}; });
      throw new Error(errBody.message || 'GitHub push failed (' + res.status + ')');
    }

    const result = await res.json();
    if (result && result.content && result.content.sha) {
      lastKnownSha = result.content.sha;
    }
    return { synced: true };
  }

  /**
   * Serializes GitHub commits so rapid consecutive edits never race.
   * If multiple edits arrive while a push is in flight, they coalesce into one follow-up push
   * carrying the latest snapshot.
   */
  function enqueueGitHubPush(data, commitMessage) {
    return new Promise(function (resolve, reject) {
      if (queuedPush) {
        queuedPush.data = data;
        queuedPush.commitMessage = commitMessage;
        queuedPush.resolvers.push({ resolve, reject });
      } else {
        queuedPush = {
          data: data,
          commitMessage: commitMessage,
          resolvers: [{ resolve, reject }],
        };
      }
      drainPushQueue();
    });
  }

  async function drainPushQueue() {
    if (pushInFlight || !queuedPush) return;
    pushInFlight = true;

    while (queuedPush) {
      const batch = queuedPush;
      queuedPush = null;
      try {
        const result = await executeSinglePush(batch.data, batch.commitMessage);
        batch.resolvers.forEach(function (r) { r.resolve(result); });
      } catch (err) {
        batch.resolvers.forEach(function (r) { r.reject(err); });
      }
    }

    pushInFlight = false;
  }

  async function saveData(data, commitMessage) {
    const clean = normalizeData(data);
    clean.updatedAt = new Date().toISOString();
    writeLocalData(clean);

    if (isGitHubConnected()) {
      const res = await enqueueGitHubPush(clean, commitMessage);
      return { data: clean, synced: res.synced };
    }
    return { data: clean, synced: false };
  }

  async function testConnection(cfg) {
    const endpoint = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
    const res = await fetch(endpoint, {
      headers: buildAuthHeaders(cfg.token),
      cache: 'no-store',
    });
    if (!res.ok) {
      const errBody = await res.json().catch(function () { return {}; });
      throw new Error(errBody.message || 'Cannot access repository (' + res.status + ')');
    }
    const repo = await res.json();
    return {
      fullName: repo.full_name,
      defaultBranch: repo.default_branch || 'main',
      canPush: Boolean(repo.permissions && repo.permissions.push),
    };
  }

  global.StorageEngine = {
    getConfig: getConfig,
    saveConfig: saveConfig,
    clearConfig: clearConfig,
    isGitHubConnected: isGitHubConnected,
    loadData: loadData,
    saveData: saveData,
    testConnection: testConnection,
    normalizeData: normalizeData,
    generateId: generateId,
  };
})(window);
