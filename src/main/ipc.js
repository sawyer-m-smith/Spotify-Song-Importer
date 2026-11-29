/**
 * ipc.js
 * Every request the window can make to the main process. The window sends a
 * named message through preload.js, and the matching handler here answers.
 */

const { ipcMain, dialog, shell, app } = require('electron');
const fs = require('fs');
const path = require('path');
const { supabase, currentUser } = require('./supabase');
const settings = require('./settings');
const library = require('./library');
const queue = require('./queue');
const syncRunner = require('./syncRunner');
const spotify = require('./spotify');
const updater = require('./updater');
const friends = require('./friends');
const { AUDIO_EXTENSIONS } = require('./config');

function register({ getWindow, applyStartWithWindows, canStartWithWindows, installUpdate, log = () => {} }) {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => fn(...args));
  const win = () => getWindow();

  // ---- App state ----
  handle('app:state', async () => {
    const user = await currentUser();
    return {
      email: user?.email ?? null,
      settings: settings.get(),
      version: app.getVersion(),
      canStartWithWindows: canStartWithWindows(),
      sync: syncRunner.getStatus(),
      spotify: spotify.status(),
      update: updater.getState(),
      jobs: queue.snapshot(),
    };
  });

  // ---- Accounts ----
  handle('auth:login', async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { ok: false, error: error.message };
    settings.set({ skipAccount: false });
    syncRunner.syncSoon(500);
    return { ok: true, email: data.user.email };
  });

  handle('auth:signup', async (email, password) => {
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) return { ok: false, error: error.message };
    if (!data.session) {
      return { ok: true, needsConfirm: true }; // Supabase sent a confirmation email
    }
    settings.set({ skipAccount: false });
    syncRunner.syncSoon(500);
    return { ok: true, email: data.user.email };
  });

  handle('auth:logout', async () => {
    await supabase.auth.signOut();
    syncRunner.setSignedOut();
    return { ok: true };
  });

  handle('auth:skip', () => {
    settings.set({ skipAccount: true });
    return { ok: true };
  });

  // ---- Importing ----
  handle('import:urls', (urls, options) => {
    const clean = (Array.isArray(urls) ? urls : [])
      .map((u) => String(u).trim())
      .filter((u) => /^https?:\/\//i.test(u));
    if (!clean.length) return { ok: false, error: 'Paste at least one link that starts with http.' };
    queue.addUrls([...new Set(clean)], {
      playlist: !!options?.playlist,
      split: !!options?.split,
      timestamps: typeof options?.timestamps === 'string' ? options.timestamps.slice(0, 20000) : '',
    });
    return { ok: true, count: clean.length };
  });

  handle('import:files', (paths) => {
    const files = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && fs.existsSync(p));
    const ok = files.filter((p) => [...AUDIO_EXTENSIONS, '.zip'].includes(path.extname(p).toLowerCase()));
    if (!ok.length) return { ok: false, error: 'Those are not audio or zip files.' };
    queue.addFiles(ok);
    return { ok: true, count: ok.length, skipped: files.length - ok.length };
  });

  handle('import:pickFiles', async () => {
    const result = await dialog.showOpenDialog(win(), {
      title: 'Choose songs or zip files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Audio and zip files', extensions: [...AUDIO_EXTENSIONS.map((e) => e.slice(1)), 'zip'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false };
    queue.addFiles(result.filePaths);
    return { ok: true, count: result.filePaths.length };
  });

  handle('import:clear', () => queue.clearFinished());

  // ---- Library ----
  handle('library:list', () => library.listSongs());
  handle('library:cover', (name) => library.getCover(name));

  handle('library:update', async (name, fields) => {
    try {
      const newName = await library.updateSong(name, fields);
      syncRunner.syncSoon();
      return { ok: true, name: newName };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  handle('library:delete', (name) => {
    try {
      library.deleteSong(name);
      syncRunner.syncSoon();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  handle('library:pickCover', async () => {
    const result = await dialog.showOpenDialog(win(), {
      title: 'Choose a cover image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  handle('library:open', () => shell.openPath(library.libraryDir()));

  handle('library:reveal', (name) => {
    const full = path.join(library.libraryDir(), path.basename(String(name)));
    if (fs.existsSync(full)) shell.showItemInFolder(full);
  });

  // ---- Sync ----
  handle('sync:now', () => syncRunner.syncNow());

  // ---- Spotify ----
  handle('spotify:connect', async () => {
    try {
      const result = await spotify.connect();
      syncRunner.syncSoon(500); // look for friends on Spotify straight away
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  handle('spotify:disconnect', () => {
    settings.set({ useSpotifyVersion: false });
    return spotify.disconnect();
  });
  handle('spotify:playlists', async () => {
    try {
      return { ok: true, playlists: await spotify.playlists() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // ---- Friends and shared collections ----
  // Each one answers { ok: true, ... } or { ok: false, error } for the window.
  const safely = (fn) => async (...args) => {
    try {
      return { ok: true, result: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  };
  handle('friends:overview', () => friends.overview(log));
  handle('friends:setName', safely((name) => friends.setName(name)));
  handle('friends:addByCode', safely((code) => friends.addByCode(code)));
  handle('friends:remove', safely((id) => friends.removeFriend(id)));
  handle('collections:create', safely((name, ids) => friends.createCollection(name, Array.isArray(ids) ? ids : [])));
  handle('collections:addMember', safely((cid, id) => friends.addMember(String(cid), String(id))));
  handle('collections:leave', safely((cid) => friends.leaveCollection(String(cid))));
  handle('collections:share', safely(async (cid, names) => {
    const count = await friends.shareSongs(String(cid), (Array.isArray(names) ? names : [names]).map(String), log);
    syncRunner.syncSoon(1000);
    return count;
  }));
  handle('collections:unshare', safely(async (cid, name) => {
    await friends.unshareSong(String(cid), String(name));
    syncRunner.syncSoon(1000);
  }));
  handle('collections:openFolder', () => shell.openPath(friends.sharedDir()));

  // ---- Updates ----
  handle('update:check', () => updater.check());
  handle('update:install', () => installUpdate());

  // ---- Settings ----
  handle('settings:set', (changes) => {
    const allowed = {};
    for (const key of ['closeToTray', 'spotifyTipDone', 'trayHintShown', 'useSpotifyVersion']) {
      if (key in (changes || {})) allowed[key] = !!changes[key];
    }
    const target = changes?.spotifyTarget;
    if (target && typeof target.id === 'string' && typeof target.name === 'string') {
      allowed.spotifyTarget = { id: target.id.slice(0, 64), name: target.name.slice(0, 200) };
    }
    if ('startWithWindows' in (changes || {})) applyStartWithWindows(!!changes.startWithWindows);
    return settings.set(allowed);
  });

  handle('settings:chooseFolder', async () => {
    const current = settings.get().libraryDir;
    const result = await dialog.showOpenDialog(win(), {
      title: 'Choose your library folder',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0] || result.filePaths[0] === current) return settings.get();
    // Forget what was synced from the old folder, so nothing gets deleted by mistake.
    for (const f of fs.readdirSync(app.getPath('userData'))) {
      if (/^sync-state-.*\.json$/.test(f)) fs.rmSync(path.join(app.getPath('userData'), f), { force: true });
    }
    const updated = settings.set({ libraryDir: result.filePaths[0] });
    syncRunner.watchFolder();
    syncRunner.syncSoon(500);
    return updated;
  });

  handle('shell:openExternal', (url) => {
    if (/^https:\/\//.test(String(url))) shell.openExternal(String(url));
  });
}

module.exports = { register };
