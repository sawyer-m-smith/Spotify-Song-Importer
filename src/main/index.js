/**
 * index.js
 * The app's starting point (the "main process"). It opens the window, puts
 * the icon in the system tray, starts background syncing, and connects all
 * the pieces in this folder together.
 */

const { app, BrowserWindow, Notification } = require('electron');
const path = require('path');
const settings = require('./settings');
const library = require('./library');
const repair = require('./repair');
const queue = require('./queue');
const syncRunner = require('./syncRunner');
const ipc = require('./ipc');
const { createTray } = require('./tray');
const { getTools } = require('./tools');
const updater = require('./updater');

let win = null;
let tray = null;
let quitting = false;

// Only one copy of the app may run. Opening it again shows the first one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(start);
}

app.setAppUserModelId('com.sawyer.songimporter'); // needed for Windows notifications

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

const log = (message) => {
  console.log(message);
  send('log', String(message));
};

function createWindow({ show }) {
  win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 640,
    minHeight: 520,
    show: false,
    backgroundColor: '#101010',
    title: 'Song Importer',
    icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js') },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (show) win.once('ready-to-show', () => win.show());

  // Closing the window hides it to the tray instead of quitting (unless turned off).
  win.on('close', (event) => {
    if (quitting || !settings.get().closeToTray) return;
    event.preventDefault();
    win.hide();
    if (!settings.get().trayHintShown && Notification.isSupported()) {
      new Notification({
        title: 'Song Importer is still running',
        body: 'It keeps syncing in the background. Find it by the clock, or turn this off in Settings.',
      }).show();
      settings.set({ trayHintShown: true });
    }
  });
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow({ show: true });
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

// "Start with Windows" only works in the installed app, not while developing.
const canStartWithWindows = () => app.isPackaged && process.platform === 'win32';

function applyStartWithWindows(enabled) {
  settings.set({ startWithWindows: enabled });
  if (canStartWithWindows()) app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  if (tray) tray.rebuild();
}

function start() {
  ipc.register({
    getWindow: () => win,
    applyStartWithWindows,
    canStartWithWindows,
    installUpdate: () => {
      quitting = true; // let the window close for real
      updater.installNow();
    },
    log,
  });

  createWindow({ show: !process.argv.includes('--hidden') });

  tray = createTray({
    show: showWindow,
    syncNow: () => syncRunner.syncNow(),
    quit: () => {
      quitting = true;
      app.quit();
    },
    canStartWithWindows,
    isStartWithWindows: () => settings.get().startWithWindows,
    setStartWithWindows: applyStartWithWindows,
  });

  // Converts songs Spotify can't play (48,000 Hz) to 44,100 Hz, then syncs the fixed files.
  const repairSongs = () =>
    repair
      .fixSampleRates([library.libraryDir(), settings.get().sharedDir], log)
      .then((fixed) => {
        if (fixed) {
          send('library-changed');
          syncRunner.syncSoon(1500);
        }
      })
      .catch((err) => log('Could not check songs for Spotify: ' + err.message));

  queue.on({
    change: (jobs) => send('jobs', jobs),
    imported: () => {
      send('library-changed');
      syncRunner.syncSoon(1500);
      repairSongs(); // for mp3 files you added yourself
    },
    log,
  });

  syncRunner.start({
    status: (status) => {
      send('sync-status', status);
      if (status.state === 'syncing') tray.setToolTip('Song Importer: syncing...');
      else tray.setToolTip('Song Importer');
    },
    libraryChanged: () => {
      send('library-changed');
      repairSongs(); // songs from another PC may still be 48,000 Hz
    },
    friendsChanged: () => {
      send('friends-changed');
      repairSongs();
    },
    log,
  });

  updater.start({ log, changed: (state) => send('update-status', state) });

  // Get yt-dlp and ffmpeg ready in the background so the first import is quick.
  getTools(log).then(() => { log('Import tools ready.'); repairSongs(); }).catch((err) => log('Could not set up yt-dlp or ffmpeg: ' + err.message));
}

app.on('before-quit', () => {
  quitting = true;
});

// With the tray, closing the last window does not quit. Quit from the tray menu.
app.on('window-all-closed', () => {
  if (!settings.get().closeToTray) app.quit();
});
