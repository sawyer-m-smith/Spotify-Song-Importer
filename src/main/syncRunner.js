/**
 * syncRunner.js
 * Decides when to sync and makes sure only one sync runs at a time.
 *
 * A sync runs when the app starts, after you log in, a few seconds after
 * anything changes in your library (imports, edits, deletes, or files you
 * add to the folder yourself), every few minutes, and when you click Sync.
 */

const fs = require('fs');
const { supabase, currentUser } = require('./supabase');
const { syncLibrary } = require('./sync');
const library = require('./library');
const { SYNC_EVERY_MINUTES } = require('./config');

let current = null;
let again = false;
let timer = null;
let watcher = null;
let status = { state: 'idle' };
let listeners = { status: () => {}, log: () => {}, libraryChanged: () => {} };

function setStatus(next) {
  status = { ...status, ...next };
  listeners.status(status);
}

/** Runs a sync now (or joins the one already running). */
function syncNow() {
  if (current) {
    again = true; // something changed mid-sync: run once more afterwards
    return current;
  }
  current = (async () => {
    const user = await currentUser();
    if (!user) {
      setStatus({ state: 'signed-out' });
      return null;
    }
    setStatus({ state: 'syncing' });
    try {
      const result = await syncLibrary({ supabase, user, folder: library.libraryDir(), log: listeners.log });
      setStatus({ state: result.failed ? 'error' : 'done', result, at: Date.now(), message: result.failed ? `${result.failed} song(s) did not sync. See Activity.` : '' });
      if (result.downloaded || result.deletedHere) listeners.libraryChanged();
      return result;
    } catch (err) {
      listeners.log('Sync problem: ' + err.message);
      setStatus({ state: 'error', message: err.message, at: Date.now() });
      return null;
    } finally {
      current = null;
      if (again) {
        again = false;
        syncSoon(1000);
      }
    }
  })();
  return current;
}

/** Waits a moment, then syncs. Many quick changes become one sync. */
function syncSoon(delay = 4000) {
  clearTimeout(timer);
  timer = setTimeout(syncNow, delay);
}

/** Notices files added, removed, or changed in the folder outside the app. */
function watchFolder() {
  if (watcher) watcher.close();
  try {
    watcher = fs.watch(library.libraryDir(), (event, name) => {
      if (!name || !String(name).toLowerCase().endsWith('.mp3') || current) return;
      listeners.libraryChanged();
      syncSoon(5000);
    });
  } catch (err) {
    listeners.log('Could not watch the library folder: ' + err.message);
  }
}

function start(events) {
  listeners = { ...listeners, ...events };
  watchFolder();
  setInterval(syncNow, SYNC_EVERY_MINUTES * 60 * 1000);
  syncNow();
}

module.exports = { start, syncNow, syncSoon, watchFolder, getStatus: () => status, setSignedOut: () => setStatus({ state: 'signed-out' }) };
