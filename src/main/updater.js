/**
 * updater.js
 * Keeps the installed app up to date. It checks for a new version when the
 * app starts and every few hours, downloads it in the background, and
 * installs it the next time the app quits (or right away if you click
 * Restart in the window).
 *
 * New versions come from GitHub Releases, which the release workflow in
 * .github/workflows publishes. Updates only run in the installed app, not
 * while developing with npm start.
 */

const { app } = require('electron');
const { autoUpdater } = require('electron-updater');

const CHECK_EVERY_HOURS = 6;
let state = { state: 'idle', version: null, message: '' };
let onChange = () => {};

function set(next) {
  state = { ...state, ...next };
  onChange(state);
}

function check() {
  if (!app.isPackaged) {
    set({ state: 'dev', message: 'Updates work in the installed app.' });
    return;
  }
  autoUpdater.checkForUpdates().catch(() => {}); // errors arrive through the 'error' event
}

function start({ log, changed }) {
  onChange = changed;
  if (!app.isPackaged) return set({ state: 'dev', message: 'Updates work in the installed app.' });

  autoUpdater.logger = { info: () => {}, warn: log, error: log, debug: () => {} };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => set({ state: 'checking', message: '' }));
  autoUpdater.on('update-not-available', () => set({ state: 'current', message: '' }));
  autoUpdater.on('update-available', (info) => set({ state: 'downloading', version: info.version }));
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', message: `${Math.round(p.percent)}%` }));
  autoUpdater.on('update-downloaded', (info) => {
    log(`Version ${info.version} is ready and will install when the app restarts.`);
    set({ state: 'ready', version: info.version, message: '' });
  });
  autoUpdater.on('error', (err) => set({ state: 'error', message: String(err?.message || err).split('\n')[0] }));

  check();
  setInterval(check, CHECK_EVERY_HOURS * 60 * 60 * 1000);
}

/** Quits and installs a downloaded update, then reopens the app. */
function installNow() {
  if (state.state === 'ready') autoUpdater.quitAndInstall(true, true);
}

module.exports = { start, check, installNow, getState: () => state };
