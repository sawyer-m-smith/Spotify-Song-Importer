/**
 * library.js
 * Everything about the song files in your library folder: listing them,
 * reading and editing their tags and cover art, renaming, and deleting.
 *
 * Songs are plain mp3 files. Their title, artist, album, and cover live
 * inside the file as ID3 tags, which is what Spotify reads.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const NodeID3 = require('node-id3');
const settings = require('./settings');
const { getTools, run } = require('./tools');

function libraryDir() {
  const dir = settings.get().libraryDir;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Turns any text into something safe to use as a Windows file name. */
function safeFileName(text) {
  const cleaned = String(text)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return cleaned.slice(0, 150) || 'Untitled';
}

/** "Song.mp3" if free, otherwise "Song (2).mp3", "Song (3).mp3", ... */
function uniqueName(dir, base, ext = '.mp3', ignore = null) {
  let name = base + ext;
  for (let n = 2; fs.existsSync(path.join(dir, name)) && name !== ignore; n++) name = `${base} (${n})${ext}`;
  return name;
}

/**
 * Checks that a name coming from the window is just a file in the library
 * (not a path like "..\\something") and returns its full path.
 */
function songPath(name) {
  if (typeof name !== 'string' || path.basename(name) !== name || !name.toLowerCase().endsWith('.mp3')) {
    throw new Error('Not a song in your library.');
  }
  const full = path.join(libraryDir(), name);
  if (!fs.existsSync(full)) throw new Error('That song is no longer in your library.');
  return full;
}

/**
 * Reads just the ID3 tag from the start of the file instead of the whole
 * song, so listing a big library stays fast.
 */
function readTags(file, { withCover = false } = {}) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(10);
    if (fs.readSync(fd, header, 0, 10, 0) < 10 || header.toString('latin1', 0, 3) !== 'ID3') return {};
    const size = ((header[6] & 0x7f) << 21) | ((header[7] & 0x7f) << 14) | ((header[8] & 0x7f) << 7) | (header[9] & 0x7f);
    const tag = Buffer.alloc(size + 10);
    fs.readSync(fd, tag, 0, tag.length, 0);
    const options = withCover ? { include: ['APIC'] } : { exclude: ['APIC'] };
    return NodeID3.read(tag, options) || {};
  } catch {
    return {};
  } finally {
    fs.closeSync(fd);
  }
}

/** Splits "Artist - Title" file names, for songs without tags. */
function guessFromName(name) {
  const base = name.replace(/\.[^.]+$/, '');
  const parts = base.split(' - ');
  return parts.length >= 2 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { artist: '', title: base };
}

const listCache = new Map(); // name -> { mtimeMs, size, song }

/** Every mp3 in the library with its title, artist, and album. */
function listSongs() {
  const dir = libraryDir();
  const names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.mp3'));
  const songs = [];
  for (const name of names) {
    let stat;
    try {
      stat = fs.statSync(path.join(dir, name));
    } catch {
      continue;
    }
    const cached = listCache.get(name);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      songs.push(cached.song);
      continue;
    }
    const tags = readTags(path.join(dir, name));
    const guess = guessFromName(name);
    const song = {
      name,
      title: tags.title || guess.title,
      artist: tags.artist || guess.artist,
      album: tags.album || '',
      size: stat.size,
      addedAt: stat.birthtimeMs || stat.mtimeMs,
    };
    listCache.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, song });
    songs.push(song);
  }
  for (const name of listCache.keys()) if (!names.includes(name)) listCache.delete(name);
  return songs;
}

/** The song's cover as a data URL the window can show, or null. */
function getCover(name) {
  const image = readTags(songPath(name), { withCover: true }).image;
  if (!image || !image.imageBuffer) return null;
  const mime = image.mime && image.mime.includes('/') ? image.mime : 'image/jpeg';
  return `data:${mime};base64,${image.imageBuffer.toString('base64')}`;
}

/** Converts any picture into a square 800x800 jpg for use as cover art. */
async function makeCoverJpg(imagePath) {
  const { ffmpeg } = await getTools();
  const out = path.join(os.tmpdir(), `cover-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  await run(ffmpeg, [
    '-y', '-loglevel', 'error', '-i', imagePath,
    '-vf', "crop='min(iw,ih)':'min(iw,ih)',scale=800:800",
    '-frames:v', '1', '-q:v', '3', out,
  ]);
  const buffer = fs.readFileSync(out);
  fs.rmSync(out, { force: true });
  return buffer;
}

/**
 * Saves new tags (and optionally a new cover) into a song, then renames the
 * file to "Artist - Title.mp3" to match. Returns the song's new file name.
 */
async function updateSong(name, { title, artist, album, coverPath }) {
  const file = songPath(name);
  const tags = {
    title: String(title ?? '').trim(),
    artist: String(artist ?? '').trim(),
    album: String(album ?? '').trim(),
  };
  if (coverPath) {
    tags.image = { mime: 'image/jpeg', type: { id: 3, name: 'front cover' }, description: 'Cover', imageBuffer: await makeCoverJpg(coverPath) };
  }
  const result = NodeID3.update(tags, file);
  if (result !== true) throw new Error('Could not save the tags: ' + (result?.message || 'unknown error'));

  const dir = libraryDir();
  const base = safeFileName(tags.artist ? `${tags.artist} - ${tags.title || 'Untitled'}` : tags.title || 'Untitled');
  const newName = uniqueName(dir, base, '.mp3', name);
  if (newName !== name) fs.renameSync(file, path.join(dir, newName));
  return newName;
}

/** Deletes a song from this PC. The next sync removes it everywhere else. */
function deleteSong(name) {
  fs.rmSync(songPath(name));
}

module.exports = {
  libraryDir,
  safeFileName,
  uniqueName,
  songPath,
  guessFromName,
  readTags,
  listSongs,
  getCover,
  makeCoverJpg,
  updateSong,
  deleteSong,
};
