/**
 * friends.js
 * Friends and shared collections.
 *
 * Friends get linked two ways:
 *   - Automatically: Spotify won't tell apps who you follow, but it will
 *     answer "do I follow this person?". The app asks that about everyone
 *     else who uses it and has connected Spotify. When you follow each other,
 *     you become friends.
 *   - By friend code: everyone has a short code like "A1B2-C3D4". Typing a
 *     friend's code adds them straight away.
 *
 * A shared collection (like "Car Music") is a set of songs that everyone in
 * it gets. Songs are uploaded to the "shared" storage bucket, and each PC
 * downloads them into the shared songs folder, which Spotify shows next to
 * your own songs. Songs you already have in your own library aren't
 * downloaded twice.
 *
 * The rules that keep this private live in supabase/friends.sql.
 */

const { app } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { supabase, currentUser } = require('./supabase');
const settings = require('./settings');
const library = require('./library');
const spotify = require('./spotify');
const { toCloudName, fromCloudName } = require('./sync');

const SHARED_BUCKET = 'shared';

// ---- Helpers ----

const stateFile = (userId) => path.join(app.getPath('userData'), `shared-state-${userId}.json`);
const readState = (userId) => {
  try {
    return JSON.parse(fs.readFileSync(stateFile(userId), 'utf8'));
  } catch {
    return { downloaded: {} }; // file name -> { hash, collection }
  }
};
const writeState = (userId, state) => fs.writeFileSync(stateFile(userId), JSON.stringify(state));

const sharedDir = () => {
  const dir = settings.get().sharedDir;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

/** Turns Supabase errors into plain words, including "you haven't run friends.sql yet". */
function check({ data, error }) {
  if (!error) return data;
  const text = error.message || String(error);
  if (/does not exist|could not find the function|schema cache/i.test(text)) {
    const err = new Error('Friends need a one-time setup in Supabase: run supabase/friends.sql in the SQL Editor.');
    err.setupNeeded = true;
    throw err;
  }
  throw new Error(text);
}

async function requireUser() {
  const user = await currentUser();
  if (!user) throw new Error('Sign in to use friends.');
  return user;
}

// ---- Your profile ----

/** Makes sure you have a profile (with a friend code), and keeps your Spotify id on it. */
async function ensureProfile(user) {
  const rows = check(await supabase.from('profiles').select('*').eq('user_id', user.id));
  const spotifyId = spotify.status().user?.id || null;
  if (!rows.length) {
    const name = String(user.email || '').split('@')[0].slice(0, 40);
    return check(await supabase.from('profiles').insert({ user_id: user.id, display_name: name, spotify_id: spotifyId }).select().single());
  }
  const profile = rows[0];
  if (spotifyId && profile.spotify_id !== spotifyId) {
    const { error } = await supabase.from('profiles').update({ spotify_id: spotifyId, updated_at: new Date().toISOString() }).eq('user_id', user.id);
    // Another account already has this Spotify id: keep going without auto-linking.
    if (!error) profile.spotify_id = spotifyId;
  }
  return profile;
}

async function setName(name) {
  const user = await requireUser();
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) throw new Error('Type a name first.');
  check(await supabase.from('profiles').update({ display_name: clean, updated_at: new Date().toISOString() }).eq('user_id', user.id));
}

// ---- Friends ----

/**
 * Asks Spotify which other app users you follow, and tells Supabase. Two
 * people who follow each other become friends. Returns the names of new friends.
 */
async function autoLink(log = () => {}) {
  const status = spotify.status();
  if (!status.connected || !status.canSeeFollows) return [];
  const user = await currentUser();
  if (!user) return [];
  const profile = await ensureProfile(user); // so others can find you by your Spotify id too
  if (!profile.spotify_id) return [];
  const candidates = check(await supabase.rpc('spotify_candidates'));
  if (!candidates.length) return [];
  const follows = await spotify.followsUsers(candidates.map((c) => c.spotify_id));
  const linked = [];
  for (const c of candidates) {
    if (!follows.get(c.spotify_id)) continue;
    const result = check(await supabase.rpc('claim_spotify_follow', { other: c.user_id }));
    if (result === 'accepted') linked.push(c.user_id);
  }
  if (linked.length) log(`Linked ${linked.length} new friend(s) through Spotify.`);
  return linked;
}

async function addByCode(code) {
  await requireUser();
  const clean = String(code || '').trim().toUpperCase();
  if (!/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(clean)) throw new Error('A friend code looks like A1B2-C3D4.');
  const rows = check(await supabase.rpc('add_friend_by_code', { code: clean }));
  return rows[0];
}

async function removeFriend(friendId) {
  const user = await requireUser();
  const [a, b] = [user.id, String(friendId)].sort();
  check(await supabase.from('friendships').delete().eq('user_a', a).eq('user_b', b));
}

// ---- Shared collections ----

async function createCollection(name, friendIds) {
  await requireUser();
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw new Error('Give the collection a name.');
  return check(await supabase.rpc('create_collection', { collection_name: clean, friend_ids: (friendIds || []).map(String) }));
}

async function addMember(collectionId, friendId) {
  await requireUser();
  check(await supabase.rpc('add_collection_member', { cid: collectionId, friend: friendId }));
}

async function leaveCollection(collectionId) {
  const user = await requireUser();
  check(await supabase.from('collection_members').delete().eq('collection_id', collectionId).eq('user_id', user.id));
}

async function songsIn(collectionIds) {
  if (!collectionIds.length) return [];
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = check(
      await supabase.from('collection_songs').select('*').in('collection_id', collectionIds).eq('deleted', false).range(from, from + 999)
    );
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

/** Shares songs from your library with a collection. */
async function shareSongs(collectionId, names, log = () => {}) {
  await requireUser();
  const bucket = supabase.storage.from(SHARED_BUCKET);
  let shared = 0;
  for (const name of names) {
    const file = library.songPath(name); // also refuses anything that isn't a song in your library
    const buffer = fs.readFileSync(file);
    const key = toCloudName(name);
    const { error } = await bucket.upload(`${collectionId}/${key}`, buffer, { contentType: 'audio/mpeg', upsert: true });
    if (error) throw new Error(error.message);
    check(
      await supabase.from('collection_songs').upsert({
        collection_id: collectionId,
        file_name: name,
        storage_key: key,
        hash: crypto.createHash('sha1').update(buffer).digest('hex'),
        size: buffer.length,
        deleted: false,
        updated_at: new Date().toISOString(),
      })
    );
    shared++;
    log(`Shared ${name}`);
  }
  return shared;
}

async function unshareSong(collectionId, name) {
  await requireUser();
  const key = toCloudName(name);
  await supabase.storage.from(SHARED_BUCKET).remove([`${collectionId}/${key}`]);
  check(
    await supabase
      .from('collection_songs')
      .update({ deleted: true, updated_at: new Date().toISOString() })
      .eq('collection_id', collectionId)
      .eq('file_name', name)
  );
}

/**
 * Makes the shared songs folder match your collections: downloads new
 * shared songs, and removes ones that were taken out of every collection.
 * Only touches files this app put there.
 */
async function syncShared(log = () => {}) {
  const user = await currentUser();
  if (!user) return null;
  const collections = check(await supabase.rpc('my_collections'));
  const rows = await songsIn(collections.map((c) => c.id));
  const dir = sharedDir();
  const own = new Set(fs.readdirSync(library.libraryDir()));
  const state = readState(user.id);
  const counts = { downloaded: 0, removed: 0, failed: 0 };

  const wanted = new Map(); // file name -> row
  for (const row of rows) {
    if (fromCloudName(row.storage_key) !== row.file_name) continue; // ignore anything odd
    if (!wanted.has(row.file_name)) wanted.set(row.file_name, row);
  }

  for (const [name, row] of wanted) {
    const dest = path.join(dir, name);
    // Already in your own library: Spotify shows it from there, so skip it here.
    if (own.has(name)) {
      if (state.downloaded[name]) {
        fs.rmSync(dest, { force: true });
        delete state.downloaded[name];
      }
      continue;
    }
    const have = state.downloaded[name];
    if (fs.existsSync(dest) && (!have || have.hash === row.hash)) continue; // up to date, or a file you put there yourself
    try {
      log(`Downloading shared song ${name}`);
      const { data: blob, error } = await supabase.storage.from(SHARED_BUCKET).download(`${row.collection_id}/${row.storage_key}`);
      if (error) throw new Error(error.message);
      const buffer = Buffer.from(await blob.arrayBuffer());
      fs.writeFileSync(dest + '.part', buffer);
      fs.renameSync(dest + '.part', dest);
      state.downloaded[name] = { hash: row.hash, collection: row.collection_id };
      counts.downloaded++;
    } catch (err) {
      counts.failed++;
      log(`Could not download shared song ${name}: ${err.message}`);
    }
  }

  for (const name of Object.keys(state.downloaded)) {
    if (wanted.has(name)) continue;
    log(`Removing shared song ${name} (no longer shared with you)`);
    fs.rmSync(path.join(dir, name), { force: true });
    delete state.downloaded[name];
    counts.removed++;
  }

  writeState(user.id, state);
  return counts;
}

// ---- Everything the Friends tab shows ----

async function overview(log = () => {}) {
  const user = await currentUser();
  const sp = spotify.status();
  const spotifyState = !sp.connected ? 'not-connected' : sp.canSeeFollows ? 'ok' : 'needs-reconnect';
  if (!user) return { signedIn: false, spotify: spotifyState };
  try {
    try {
      await autoLink(log);
    } catch (err) {
      if (err.setupNeeded) throw err;
      log('Could not check Spotify for friends: ' + err.message);
    }
    const profile = await ensureProfile(user);
    const friends = check(await supabase.rpc('my_friends'));
    const collections = check(await supabase.rpc('my_collections'));
    const songs = await songsIn(collections.map((c) => c.id));
    return {
      signedIn: true,
      me: user.id,
      spotify: spotifyState,
      sharedDir: settings.get().sharedDir,
      profile: { name: profile.display_name, code: profile.friend_code, spotifyLinked: !!profile.spotify_id },
      friends: friends.map((f) => ({
        id: f.user_id,
        name: f.display_name || 'Unnamed friend',
        status: f.status, // accepted, or pending
        waitingOn: f.status === 'pending' ? (f.requested_by === user.id ? 'them' : 'you') : null,
        source: f.source,
      })),
      collections: collections.map((c) => ({
        id: c.id,
        name: c.name,
        mine: c.owner === user.id,
        members: (c.members || []).map((m) => ({ id: m.user_id, name: m.user_id === user.id ? 'You' : m.display_name || 'Friend' })),
        songs: songs.filter((s) => s.collection_id === c.id).map((s) => ({ name: s.file_name, mine: s.added_by === user.id })),
      })),
    };
  } catch (err) {
    return { signedIn: true, spotify: spotifyState, error: err.message, setupNeeded: !!err.setupNeeded };
  }
}

module.exports = {
  overview,
  setName,
  addByCode,
  removeFriend,
  autoLink,
  createCollection,
  addMember,
  leaveCollection,
  shareSongs,
  unshareSong,
  syncShared,
  sharedDir,
};
