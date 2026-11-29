/**
 * queue.js
 * The import queue. Links and files are added to a list and imported one at
 * a time, so pasting 50 links doesn't start 50 downloads at once. The window
 * gets the whole list every time something changes, to show progress.
 */

const path = require('path');
const importer = require('./importer');
const matcher = require('./matcher');
const spotify = require('./spotify');
const settings = require('./settings');

let nextId = 1;
let jobs = [];
let running = false;
let listeners = { change: () => {}, imported: () => {}, log: () => {} };

function snapshot() {
  return jobs.map(({ id, kind, label, status, percent, detail, error, saved, onSpotify }) => ({
    id, kind, label, status, percent, detail, error, saved, onSpotify,
  }));
}

const changed = () => listeners.change(snapshot());

function update(job, fields) {
  Object.assign(job, fields);
  changed();
}

function add(job) {
  jobs.push({ id: nextId++, status: 'waiting', percent: 0, detail: '', error: '', saved: [], onSpotify: [], ...job });
}

/** Adds links (one song each, or whole playlists if asked). */
function addUrls(urls, { playlist = false } = {}) {
  for (const url of urls) {
    add({ kind: 'url', label: url, source: url, playlist: playlist && importer.isPlaylistUrl(url) });
  }
  changed();
  processNext();
}

/** Adds files from the computer. Zips are unpacked into one job per song. */
function addFiles(paths) {
  for (const file of paths) {
    if (path.extname(file).toLowerCase() === '.zip') {
      try {
        const { files, cleanup } = importer.expandZip(file);
        if (!files.length) {
          add({ kind: 'file', label: path.basename(file), status: 'failed', error: 'No audio files in this zip.' });
        }
        files.forEach((f, i) =>
          add({ kind: 'file', label: path.basename(f), source: f, cleanup: i === files.length - 1 ? cleanup : null })
        );
      } catch (err) {
        add({ kind: 'file', label: path.basename(file), status: 'failed', error: 'Could not open zip: ' + err.message });
      }
    } else {
      add({ kind: 'file', label: path.basename(file), source: file });
    }
  }
  changed();
  processNext();
}

/** Downloads a link the normal way. Resolves with the new file names. */
function download(job, url, playlist, prefix = '') {
  return importer.importUrl(url, {
    playlist,
    log: listeners.log,
    onUpdate: ({ percent, detail }) => update(job, { percent, detail: prefix + (detail || 'Downloading...') }),
  });
}

/**
 * With "Use Spotify's version" on: each song in the link that Spotify has is
 * added to your chosen playlist (or Liked Songs) instead of being downloaded.
 * Songs Spotify does not have are downloaded as usual.
 */
async function importUsingSpotify(job) {
  const target = settings.get().spotifyTarget;
  update(job, { detail: 'Reading link...' });
  let items;
  try {
    items = await matcher.readLink(job.source, { playlist: job.playlist, log: listeners.log });
  } catch (err) {
    listeners.log(`Could not read ${job.label} for Spotify matching, downloading instead: ${err.message}`);
    return download(job, job.source, job.playlist);
  }

  const saved = [];
  for (const [i, item] of items.entries()) {
    const prefix = items.length > 1 ? `Song ${i + 1} of ${items.length}: ` : '';
    update(job, { percent: (i / items.length) * 100, detail: prefix + 'Checking Spotify...' });
    let track = null;
    try {
      track = await matcher.findOnSpotify(item);
    } catch (err) {
      listeners.log(`Spotify search failed for ${item.label}: ${err.message}`);
    }
    if (track) {
      const artists = track.artists.map((a) => a.name).join(', ');
      const added = await spotify.addToTarget(target, track);
      listeners.log(`${added ? 'Added' : 'Already in'} ${target.name}: ${track.name} by ${artists}`);
      job.onSpotify.push({ name: track.name, artists, added });
    } else {
      try {
        saved.push(...(await download(job, item.url, false, prefix)));
      } catch (err) {
        if (items.length === 1) throw err;
        listeners.log(`Import failed for ${item.label}: ${err.message}`);
      }
    }
  }
  return saved;
}

const useSpotify = () => settings.get().useSpotifyVersion && spotify.status().connected;

async function processNext() {
  if (running) return;
  const job = jobs.find((j) => j.status === 'waiting');
  if (!job) return;
  running = true;
  update(job, { status: 'working', detail: job.kind === 'url' ? 'Starting...' : 'Adding...' });

  try {
    let saved;
    if (job.kind === 'url') {
      saved = useSpotify() ? await importUsingSpotify(job) : await download(job, job.source, job.playlist);
    } else {
      saved = [await importer.importFile(job.source, { log: listeners.log })];
    }
    const parts = [];
    if (job.onSpotify.length) parts.push(`${job.onSpotify.length} on Spotify, added to ${settings.get().spotifyTarget.name}`);
    if (saved.length) parts.push(saved.length === 1 && !job.onSpotify.length ? saved[0] : `${saved.length} downloaded`);
    update(job, { status: 'done', percent: 100, saved, detail: parts.join(', ') });
    if (saved.length) listeners.imported(saved);
  } catch (err) {
    listeners.log(`Import failed for ${job.label}: ${err.message}`);
    update(job, { status: 'failed', error: err.message });
  } finally {
    if (job.cleanup) job.cleanup();
    running = false;
    processNext();
  }
}

/** Removes finished and failed jobs from the list. */
function clearFinished() {
  jobs = jobs.filter((j) => j.status === 'waiting' || j.status === 'working');
  changed();
}

function on(events) {
  listeners = { ...listeners, ...events };
}

module.exports = { addUrls, addFiles, clearFinished, snapshot, on };
