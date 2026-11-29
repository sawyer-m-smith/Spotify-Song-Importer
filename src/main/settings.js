/**
 * settings.js
 * Loads and saves the user's settings (library folder, tray behavior, and so
 * on) in settings.json inside the app's data folder.
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const file = () => path.join(app.getPath('userData'), 'settings.json');

function defaults() {
  return {
    libraryDir: path.join(app.getPath('music'), 'Spotify Imports'),
    sharedDir: path.join(app.getPath('music'), 'Spotify Imports (Shared)'),
    closeToTray: true,
    startWithWindows: false,
    skipAccount: false, // true when the user chose to use the app without signing in
    trayHintShown: false,
    spotifyTipDone: false,
    useSpotifyVersion: false, // add the real Spotify song instead of downloading, when one exists
    spotifyTarget: { id: 'liked', name: 'Liked Songs' }, // where matched songs are added
  };
}

let cache = null;

function get() {
  if (!cache) {
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {
      // first run or unreadable file: use defaults
    }
    cache = { ...defaults(), ...saved };
  }
  return { ...cache };
}

function set(changes) {
  cache = { ...get(), ...changes };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(cache, null, 2));
  return get();
}

module.exports = { get, set };
