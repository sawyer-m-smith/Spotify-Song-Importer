/**
 * sync.js
 * Keeps your library the same on every PC you log in on.
 *
 * Where things live in Supabase:
 *   - The mp3 files:  storage bucket "songs", in a folder named after your user id
 *   - A list of them: database table "songs", one row per song with a
 *                     fingerprint (hash) of the file, when it last changed,
 *                     and whether it was deleted
 *
 * This PC also remembers what the cloud looked like after its last sync
 * (sync-state-<user>.json). Comparing the folder, the cloud list, and that
 * memory tells us what happened to each song since last time:
 *
 *   new here             -> upload it
 *   edited here          -> upload the new version
 *   new or edited in the cloud -> download it
 *   deleted here         -> mark it deleted in the cloud (other PCs delete it too)
 *   deleted in the cloud -> delete it here
 *   edited in both places -> the most recent edit wins
 *
 * Cloud file names are the local file name in base64url, because Supabase
 * storage rejects emoji, accents, and brackets that song titles often have.
 */

const { app } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SONGS_BUCKET, SONGS_TABLE } = require('./config');

const toCloudName = (name) => Buffer.from(name, 'utf8').toString('base64url');

function fromCloudName(cloudName) {
  const name = Buffer.from(cloudName, 'base64url').toString('utf8');
  // Only accept plain mp3 file names, never anything that could be a path.
  if (!name.toLowerCase().endsWith('.mp3') || /[\\/]/.test(name) || name.startsWith('.')) return null;
  return name;
}

// ---- Small JSON files in the app's data folder ----

const dataFile = (name) => path.join(app.getPath('userData'), name);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

// ---- File fingerprints (cached, so unchanged files are not re-read) ----

function hashFile(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

function scanFolder(folder) {
  const cacheFile = dataFile('hash-cache.json');
  const cache = readJson(cacheFile);
  const result = new Map();
  for (const name of fs.readdirSync(folder)) {
    if (!name.toLowerCase().endsWith('.mp3')) continue;
    const full = path.join(folder, name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    const key = full;
    const hit = cache[key];
    const hash = hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size ? hit.hash : hashFile(full);
    cache[key] = { mtimeMs: stat.mtimeMs, size: stat.size, hash };
    result.set(name, { hash, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  for (const key of Object.keys(cache)) if (!fs.existsSync(key)) delete cache[key];
  writeJson(cacheFile, cache);
  return result;
}

// ---- Reading the cloud ----

async function loadCloud(supabase, userId) {
  const rows = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(SONGS_TABLE).select('*').eq('user_id', userId).range(from, from + 999);
    if (error) {
      if (/relation|does not exist|schema cache/i.test(error.message)) {
        throw new Error('The songs table is missing in Supabase. Run supabase/schema.sql in the SQL Editor.');
      }
      throw new Error('Could not read your cloud library: ' + error.message);
    }
    for (const row of data) rows.set(row.file_name, row);
    if (data.length < 1000) break;
  }

  // Songs uploaded by the first version of the app have a file but no row.
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(SONGS_BUCKET).list(userId, { limit: 1000, offset });
    if (error) throw new Error('Could not read your cloud files: ' + error.message);
    for (const object of data) {
      const name = object.id ? fromCloudName(object.name) : null;
      if (name && !rows.has(name)) {
        rows.set(name, { file_name: name, storage_key: object.name, hash: null, deleted: false, updated_at: null, legacy: true });
      }
    }
    if (data.length < 1000) break;
  }
  return rows;
}

// ---- The sync itself ----

async function syncLibrary({ supabase, user, folder, log = () => {} }) {
  fs.mkdirSync(folder, { recursive: true });
  const stateFile = dataFile(`sync-state-${user.id}.json`);
  const state = readJson(stateFile); // name -> { hash, updated_at } as of the last sync
  const local = scanFolder(folder);
  const cloud = await loadCloud(supabase, user.id);
  // Safety net: if the folder is suddenly empty (a new folder was chosen, or
  // a drive is unplugged), download everything instead of deleting it all.
  if (local.size === 0 && Object.keys(state).length > 0) {
    log('Your library folder is empty, so everything will be downloaded again.');
    for (const key of Object.keys(state)) delete state[key];
  }

  const counts = { uploaded: 0, downloaded: 0, deletedHere: 0, deletedInCloud: 0, failed: 0 };

  const bucket = supabase.storage.from(SONGS_BUCKET);

  async function upload(name, info) {
    log(`Uploading ${name}`);
    const key = toCloudName(name);
    const { error } = await bucket.upload(`${user.id}/${key}`, fs.readFileSync(path.join(folder, name)), {
      contentType: 'audio/mpeg',
      upsert: true,
    });
    if (error) throw new Error(error.message);
    const { data, error: rowError } = await supabase
      .from(SONGS_TABLE)
      .upsert({ user_id: user.id, file_name: name, storage_key: key, hash: info.hash, size: info.size, deleted: false, updated_at: new Date().toISOString() })
      .select('updated_at')
      .single();
    if (rowError) throw new Error(rowError.message);
    state[name] = { hash: info.hash, updated_at: data.updated_at };
    counts.uploaded++;
  }

  async function download(name, row) {
    log(`Downloading ${name}`);
    const { data: blob, error } = await bucket.download(`${user.id}/${row.storage_key}`);
    if (error) throw new Error(error.message);
    const buffer = Buffer.from(await blob.arrayBuffer());
    const hash = crypto.createHash('sha1').update(buffer).digest('hex');
    // Write to a temporary name first so Spotify never sees a half-written file.
    const dest = path.join(folder, name);
    fs.writeFileSync(dest + '.part', buffer);
    fs.renameSync(dest + '.part', dest);
    let updatedAt = row.updated_at;
    if (row.legacy) {
      const { data, error: rowError } = await supabase
        .from(SONGS_TABLE)
        .upsert({ user_id: user.id, file_name: name, storage_key: row.storage_key, hash, size: buffer.length, deleted: false, updated_at: new Date().toISOString() })
        .select('updated_at')
        .single();
      if (rowError) throw new Error(rowError.message);
      updatedAt = data.updated_at;
    }
    state[name] = { hash, updated_at: updatedAt };
    counts.downloaded++;
  }

  async function markDeletedInCloud(name, row) {
    log(`Removing ${name} from the cloud (deleted on this PC)`);
    await bucket.remove([`${user.id}/${row.storage_key}`]);
    const { error } = await supabase
      .from(SONGS_TABLE)
      .upsert({ user_id: user.id, file_name: name, storage_key: row.storage_key, hash: row.hash, size: row.size ?? null, deleted: true, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
    delete state[name];
    counts.deletedInCloud++;
  }

  function deleteHere(name) {
    log(`Deleting ${name} (deleted on another PC)`);
    fs.rmSync(path.join(folder, name), { force: true });
    delete state[name];
    counts.deletedHere++;
  }

  const names = new Set([...local.keys(), ...cloud.keys(), ...Object.keys(state)]);
  for (const name of names) {
    const here = local.get(name);
    const row = cloud.get(name);
    const before = state[name];
    try {
      if (here && (!row || row.deleted)) {
        // Deleted elsewhere and untouched here since: delete. Otherwise it's new: upload.
        if (row && row.deleted && before && before.hash === here.hash) deleteHere(name);
        else await upload(name, here);
      } else if (here && row) {
        if (row.legacy) {
          await upload(name, here); // give old uploads a proper row
        } else if (row.hash === here.hash) {
          state[name] = { hash: here.hash, updated_at: row.updated_at };
        } else {
          const changedHere = !before || before.hash !== here.hash;
          const changedInCloud = !before || before.updated_at !== row.updated_at;
          if (changedHere && !changedInCloud) await upload(name, here);
          else if (changedInCloud && !changedHere) await download(name, row);
          else if (here.mtimeMs > Date.parse(row.updated_at)) await upload(name, here);
          else await download(name, row);
        }
      } else if (row && !row.deleted) {
        // In the cloud, not here. If this PC had it and the cloud copy is
        // unchanged, it was deleted here. Otherwise it's new: download.
        if (before && !row.legacy && before.updated_at === row.updated_at) await markDeletedInCloud(name, row);
        else await download(name, row);
      } else {
        delete state[name]; // gone everywhere
      }
    } catch (err) {
      counts.failed++;
      log(`Sync failed for ${name}: ${err.message}`);
    }
  }

  writeJson(stateFile, state);
  const total = fs.readdirSync(folder).filter((n) => n.toLowerCase().endsWith('.mp3')).length;
  return { ...counts, total };
}

module.exports = { syncLibrary, toCloudName, fromCloudName };
