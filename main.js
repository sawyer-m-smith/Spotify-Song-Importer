// The "brain" of the app. It runs first, opens the window, and does all the
// real work the window asks for: importing songs, logging in, and syncing.
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const supabase = require('./supabase');
const { ensureBinaries } = require('./lib/binaries');
const { importLink } = require('./lib/importer');
const { syncLibrary } = require('./lib/sync');

const SYNC_EVERY_MINUTES = 10;

let win = null;
let toolsPromise = null;
let currentSync = null;

const libraryFolder = () => path.join(app.getPath('music'), 'Spotify Imports');

// Send a message to the window (if it is open).
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function log(message) {
  console.log(message);
  send('log', message);
}

// yt-dlp and ffmpeg are found or downloaded once, then reused.
function getTools() {
  if (!toolsPromise) {
    toolsPromise = ensureBinaries({
      projectBin: path.join(__dirname, 'bin'),
      userBin: path.join(app.getPath('userData'), 'bin'),
      log,
    }).catch((err) => {
      toolsPromise = null; // let the next import try again
      throw err;
    });
  }
  return toolsPromise;
}

async function currentUser() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

// Only one sync runs at a time. Asking again while one runs just waits for it.
function runSync() {
  if (currentSync) return currentSync;
  currentSync = (async () => {
    send('sync-status', { state: 'syncing' });
    try {
      const result = await syncLibrary({ supabase, folder: libraryFolder(), log });
      send('sync-status', { state: 'done', ...result, at: Date.now() });
      return result;
    } catch (err) {
      log('Sync problem: ' + err.message);
      send('sync-status', { state: 'error', message: err.message });
      throw err;
    } finally {
      currentSync = null;
    }
  })();
  return currentSync;
}

// Sync in the background without crashing if it fails (the window shows the error).
async function syncIfLoggedIn() {
  if (await currentUser()) runSync().catch(() => {});
}

function createWindow() {
  win = new BrowserWindow({
    width: 760,
    height: 640,
    minWidth: 520,
    minHeight: 520,
    backgroundColor: '#121212',
    title: 'Song Importer',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.loadFile('index.html');

  win.webContents.on('did-finish-load', () => {
    getTools()
      .then(() => log('Tools ready.'))
      .catch((err) => log('Could not set up yt-dlp or ffmpeg: ' + err.message));
    syncIfLoggedIn();
  });
}

// ---- Messages from the window ----

ipcMain.handle('state:get', async () => {
  const user = await currentUser();
  return { email: user?.email ?? null, folder: libraryFolder() };
});

ipcMain.handle('auth:login', async (event, email, password) => {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, error: error.message };
  syncIfLoggedIn();
  return { ok: true, email: data.user.email };
});

ipcMain.handle('auth:logout', async () => {
  await supabase.auth.signOut();
  return { ok: true };
});

ipcMain.handle('import', async (event, url) => {
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'That does not look like a link.' };
  try {
    const { ytdlp, binDir } = await getTools();
    fs.mkdirSync(libraryFolder(), { recursive: true });
    log('Importing ' + url);
    const file = await importLink({
      url,
      outDir: libraryFolder(),
      ytdlp,
      binDir,
      onLog: log,
      onProgress: (pct) => send('import-progress', pct),
    });
    const name = file ? path.basename(file) : null;
    log('Saved ' + (name || 'song'));
    syncIfLoggedIn(); // upload the new song right away
    return { ok: true, name };
  } catch (err) {
    log('Import failed: ' + err.message);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('sync', async () => {
  try {
    return { ok: true, ...(await runSync()) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('library:open', async () => {
  fs.mkdirSync(libraryFolder(), { recursive: true });
  await shell.openPath(libraryFolder());
});

// ---- App start and stop ----

app.whenReady().then(() => {
  createWindow();
  setInterval(syncIfLoggedIn, SYNC_EVERY_MINUTES * 60 * 1000);
});

app.on('window-all-closed', () => app.quit());
