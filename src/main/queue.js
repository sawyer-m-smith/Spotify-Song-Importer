/**
 * queue.js
 * The import queue. Links and files are added to a list and imported one at
 * a time, so pasting 50 links doesn't start 50 downloads at once. The window
 * gets the whole list every time something changes, to show progress.
 */

const path = require('path');
const importer = require('./importer');

let nextId = 1;
let jobs = [];
let running = false;
let listeners = { change: () => {}, imported: () => {}, log: () => {} };

function snapshot() {
  return jobs.map(({ id, kind, label, status, percent, detail, error, saved }) => ({
    id, kind, label, status, percent, detail, error, saved,
  }));
}

const changed = () => listeners.change(snapshot());

function update(job, fields) {
  Object.assign(job, fields);
  changed();
}

function add(job) {
  jobs.push({ id: nextId++, status: 'waiting', percent: 0, detail: '', error: '', saved: [], ...job });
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

async function processNext() {
  if (running) return;
  const job = jobs.find((j) => j.status === 'waiting');
  if (!job) return;
  running = true;
  update(job, { status: 'working', detail: job.kind === 'url' ? 'Starting...' : 'Adding...' });

  try {
    let saved;
    if (job.kind === 'url') {
      saved = await importer.importUrl(job.source, {
        playlist: job.playlist,
        log: listeners.log,
        onUpdate: ({ percent, detail }) => update(job, { percent, detail: detail || 'Downloading...' }),
      });
    } else {
      saved = [await importer.importFile(job.source, { log: listeners.log })];
    }
    update(job, { status: 'done', percent: 100, saved, detail: saved.length > 1 ? `${saved.length} songs added` : saved[0] });
    listeners.imported(saved);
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
