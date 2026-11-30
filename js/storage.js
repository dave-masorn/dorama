/**
 * storage.js — Data persistence & GitHub Contents API sync for simD2Wlink.
 *
 * Read flow (Smart TV friendly, zero login):
 *   1. If GitHub token is configured on this device, reads live from GitHub API (instant, bypasses CDN cache).
 *   2. Otherwise fetches ./data/dramas.json with a cache-busting query param.
 *   3. Merges with localStorage draft when working locally without a token.
 *
 * Write flow (Phone / Laptop):
 *   1. Saves immediately to localStorage.
 *   2. If GitHub token is configured, commits data/dramas.json directly to the repo via GitHub REST API.
 */

(function (global) {
  'use strict';

  const LOCAL_DATA_KEY = 'simd2w_local_data_v1';
  const GH_CONFIG_KEY = 'simd2w_gh_config_v1';
  const DEFAULT_FILE_PATH = 'data/dramas.json';

  let lastKnownSha = null;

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

  function normalizeData(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.dramas)) {
      return {
        version: 1,
        updatedAt: new Date().toISOString(),
        dramas: [],
      };
    }
    return {
      version: data.version || 1,
      updatedAt: data.updatedAt || new Date().toISOString(),
      dramas: data.dramas.map(function (d) {
        return {
          id: String(d.id || generateId('drama')),
          title: String(d.title || 'Untitled Drama'),
          status: ['watching', 'watched', 'plan'].includes(d.status) ? d.status : 'watching',
          thumbnail: String(d.thumbnail || ''),
          year: String(d.year || ''),
          totalEpisodes: d.totalEpisodes ? Number(d.totalEpisodes) : null,
          notes: String(d.notes || ''),
          createdAt: d.createdAt || new Date().toISOString(),
          updatedAt: d.updatedAt || new Date().toISOString(),
          episodes: Array.isArray(d.episodes)
            ? d.episodes.map(function (ep, idx) {
                return {
                  id: String(ep.id || generateId('ep')),
                  number: ep.number !== undefined && ep.number !== null && ep.number !== '' ? Number(ep.number) : idx + 1,
                  title: String(ep.title || 'Episode ' + (idx + 1)),
                  url: String(ep.url || ''),
                  note: String(ep.note || ''),
                  watched: Boolean(ep.watched),
                  addedAt: ep.addedAt || new Date().toISOString(),
                };
              })
            : [],
        };
      }),
    };
  }

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + rand;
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

  async function fetchFromGitHubApi(cfg) {
    const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cfg.filePath}?ref=${encodeURIComponent(cfg.branch)}&t=${Date.now()}`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + cfg.token,
      },
      cache: 'no-store',
    });

    if (res.status === 404) {
      lastKnownSha = null;
      return null;
    }

    if (!res.ok) {
      const errBody = await res.json().catch(function () { return {}; });
      throw new Error(errBody.message || 'GitHub API error (' + res.status + ')');
    }

    const payload = await res.json();
    lastKnownSha = payload.sha || null;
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

    // 1. If GitHub token is connected, prefer GitHub API (always freshest, no Pages CDN delay)
    if (isGitHubConnected(cfg)) {
      try {
        const remote = await fetchFromGitHubApi(cfg);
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

    // 2. Otherwise fetch static data/dramas.json (works on Smart TV & local dev server)
    try {
      const staticData = await fetchStaticJson();
      if (!forceRemote && localData && localData.updatedAt > staticData.updatedAt) {
        return { data: localData, source: 'local' };
      }
      writeLocalData(staticData);
      return { data: staticData, source: 'static' };
    } catch (err) {
      if (localData) {
        return { data: localData, source: 'local' };
      }
      const empty = normalizeData({ dramas: [] });
      writeLocalData(empty);
      return { data: empty, source: 'empty' };
    }
  }

  async function pushToGitHub(data, commitMessage) {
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
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + cfg.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    }

    // Ensure we have current SHA
    if (!lastKnownSha) {
      try {
        const check = await fetch(endpoint + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now(), {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + cfg.token,
          },
          cache: 'no-store',
        });
        if (check.ok) {
          const meta = await check.json();
          lastKnownSha = meta.sha || null;
        }
      } catch {
        // proceed without sha (e.g. creating file for the first time)
      }
    }

    let res = await attemptPut(lastKnownSha);

    // Retry once on SHA conflict (409)
    if (res.status === 409) {
      const check = await fetch(endpoint + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now(), {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + cfg.token,
        },
        cache: 'no-store',
      });
      if (check.ok) {
        const meta = await check.json();
        lastKnownSha = meta.sha || null;
        res = await attemptPut(lastKnownSha);
      }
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

  async function saveData(data, commitMessage) {
    const clean = normalizeData(data);
    clean.updatedAt = new Date().toISOString();
    writeLocalData(clean);

    if (isGitHubConnected()) {
      const res = await pushToGitHub(clean, commitMessage);
      return { data: clean, synced: res.synced };
    }
    return { data: clean, synced: false };
  }

  async function testConnection(cfg) {
    const endpoint = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
    const res = await fetch(endpoint, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + cfg.token,
      },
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
    pushToGitHub: pushToGitHub,
    testConnection: testConnection,
    normalizeData: normalizeData,
    generateId: generateId,
  };
})(window);
