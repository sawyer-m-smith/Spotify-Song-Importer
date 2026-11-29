/**
 * spotify.js
 * Connects to your Spotify account so the app can use Spotify's own version
 * of a song when it exists. Those play everywhere, even on a TV or speaker,
 * which local files never can.
 *
 * Signing in uses Spotify's "PKCE" flow, the safe way for desktop apps:
 * your browser opens Spotify's login page, Spotify sends a one-time code
 * back to a tiny web server this app runs on your own PC (127.0.0.1), and
 * the app trades that code for a token. No password or secret key is stored.
 */

const { app, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { SPOTIFY_CLIENT_ID, SPOTIFY_REDIRECT_PORT } = require('./config');

const REDIRECT_URI = `http://127.0.0.1:${SPOTIFY_REDIRECT_PORT}/callback`;
const SCOPES = ['playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-private', 'playlist-modify-public', 'user-library-read', 'user-library-modify', 'user-follow-read'];

const tokenFile = () => path.join(app.getPath('userData'), 'spotify.json');

function loadTokens() {
  try {
    return JSON.parse(fs.readFileSync(tokenFile(), 'utf8'));
  } catch {
    return null;
  }
}

function saveTokens(tokens) {
  if (tokens) fs.writeFileSync(tokenFile(), JSON.stringify(tokens));
  else fs.rmSync(tokenFile(), { force: true });
}

const isConfigured = () => !!SPOTIFY_CLIENT_ID;

async function tokenRequest(params) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: SPOTIFY_CLIENT_ID, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || `Spotify sign-in failed (${res.status})`);
  const old = loadTokens() || {};
  const tokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || old.refresh_token, // Spotify may or may not send a new one
    expires_at: Date.now() + (data.expires_in - 60) * 1000,
    scope: data.scope || old.scope || '', // what the app is allowed to do
    user: old.user,
  };
  saveTokens(tokens);
  return tokens;
}

// ---- Connecting ----

let pendingServer = null;

/** Opens Spotify's login page and resolves once you approve (or rejects). */
function connect() {
  if (!isConfigured()) return Promise.reject(new Error('Spotify is not set up yet: the app needs a Spotify Client ID.'));
  if (pendingServer) pendingServer.close();

  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');

  return new Promise((resolve, reject) => {
    const finish = (res, ok, message) => {
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>Song Importer</title>
        <body style="font:16px system-ui;background:#101010;color:#eee;display:grid;place-items:center;height:100vh;margin:0">
        <div style="text-align:center"><h2>${ok ? 'Spotify is connected' : 'Spotify was not connected'}</h2>
        <p>${message}</p></div></body>`);
    };

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, REDIRECT_URI);
      if (url.pathname !== '/callback') {
        res.writeHead(404);
        return res.end();
      }
      server.close();
      pendingServer = null;
      clearTimeout(timeout);
      if (url.searchParams.get('state') !== state || url.searchParams.get('error')) {
        finish(res, false, 'You can close this tab and try again from the app.');
        return reject(new Error(url.searchParams.get('error') === 'access_denied' ? 'Spotify access was not allowed.' : 'Spotify sign-in did not finish.'));
      }
      try {
        await tokenRequest({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: REDIRECT_URI, code_verifier: verifier });
        const me = await api('/me');
        saveTokens({ ...loadTokens(), user: { id: me.id, name: me.display_name || me.id } });
        finish(res, true, 'You can close this tab and go back to Song Importer.');
        resolve(status());
      } catch (err) {
        finish(res, false, 'Something went wrong. You can close this tab and try again.');
        reject(err);
      }
    });

    const timeout = setTimeout(() => {
      server.close();
      pendingServer = null;
      reject(new Error('Spotify sign-in timed out. Try again.'));
    }, 5 * 60 * 1000);

    server.on('error', (err) => reject(new Error('Could not start the Spotify sign-in: ' + err.message)));
    server.listen(SPOTIFY_REDIRECT_PORT, '127.0.0.1', () => {
      pendingServer = server;
      const params = new URLSearchParams({
        client_id: SPOTIFY_CLIENT_ID,
        response_type: 'code',
        redirect_uri: REDIRECT_URI,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        scope: SCOPES.join(' '),
        state,
      });
      shell.openExternal(`https://accounts.spotify.com/authorize?${params}`);
    });
  });
}

function disconnect() {
  saveTokens(null);
  playlistCache = null;
  return status();
}

function status() {
  const tokens = loadTokens();
  const connected = !!tokens?.refresh_token;
  return {
    configured: isConfigured(),
    connected,
    user: tokens?.user || null,
    // Connections made before friends existed can't see who you follow until you reconnect.
    canSeeFollows: connected && String(tokens?.scope || '').split(' ').includes('user-follow-read'),
  };
}

// ---- Calling the Spotify Web API ----

async function accessToken() {
  let tokens = loadTokens();
  if (!tokens?.refresh_token) throw new Error('Spotify is not connected.');
  if (!tokens.access_token || Date.now() >= tokens.expires_at) {
    tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
  }
  return tokens.access_token;
}

async function api(pathOrUrl, { method = 'GET', body, retry = 2 } = {}) {
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `https://api.spotify.com/v1${pathOrUrl}`;
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429 && retry > 0) {
    const wait = Math.min(Number(res.headers.get('retry-after') || 2), 30);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return api(pathOrUrl, { method, body, retry: retry - 1 });
  }
  if (res.status === 401 && retry > 0) {
    saveTokens({ ...loadTokens(), access_token: null }); // force a refresh
    return api(pathOrUrl, { method, body, retry: retry - 1 });
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ? `Spotify: ${data.error.message}` : `Spotify error ${res.status}`);
  return data;
}

// ---- Playlists ----

let playlistCache = null;

/** Your playlists that the app can add songs to (yours or collaborative). */
async function playlists() {
  if (playlistCache && Date.now() - playlistCache.at < 60 * 1000) return playlistCache.list;
  const me = status().user;
  const list = [];
  for (let url = '/me/playlists?limit=50'; url; ) {
    const page = await api(url);
    for (const p of page.items || []) {
      if (p && (p.owner?.id === me?.id || p.collaborative)) list.push({ id: p.id, name: p.name });
    }
    url = page.next;
  }
  playlistCache = { at: Date.now(), list };
  return list;
}

const trackIdsInTarget = new Map(); // target id -> { at, ids:Set }

async function targetHas(target, trackId) {
  let cached = trackIdsInTarget.get(target.id);
  if (!cached || Date.now() - cached.at > 5 * 60 * 1000) {
    const ids = new Set();
    if (target.id !== 'liked') {
      for (let url = `/playlists/${target.id}/tracks?fields=items(track(id)),next&limit=100`; url; ) {
        const page = await api(url);
        for (const item of page.items || []) if (item.track?.id) ids.add(item.track.id);
        url = page.next;
      }
    }
    cached = { at: Date.now(), ids };
    trackIdsInTarget.set(target.id, cached);
  }
  if (target.id === 'liked') {
    const [saved] = await api(`/me/tracks/contains?ids=${trackId}`);
    return saved;
  }
  return cached.ids.has(trackId);
}

/** Adds a track to Liked Songs or a playlist. Returns false if it was already there. */
async function addToTarget(target, track) {
  if (await targetHas(target, track.id)) return false;
  if (target.id === 'liked') await api(`/me/tracks?ids=${track.id}`, { method: 'PUT' });
  else {
    await api(`/playlists/${target.id}/tracks`, { method: 'POST', body: { uris: [track.uri] } });
    trackIdsInTarget.get(target.id)?.ids.add(track.id);
  }
  return true;
}

async function search(query, limit = 8) {
  const data = await api(`/search?type=track&limit=${limit}&q=${encodeURIComponent(query)}`);
  return data?.tracks?.items || [];
}

/** For each Spotify user id, whether you follow them. */
async function followsUsers(ids) {
  const result = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const answers = await api(`/me/following/contains?type=user&ids=${chunk.map(encodeURIComponent).join(',')}`);
    chunk.forEach((id, n) => result.set(id, !!answers?.[n]));
  }
  return result;
}

module.exports = { connect, disconnect, status, playlists, search, addToTarget, followsUsers, isConfigured, REDIRECT_URI };
