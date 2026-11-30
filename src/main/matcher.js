/**
 * matcher.js
 * Figures out whether a YouTube or SoundCloud link is a song that is also on
 * Spotify. It reads the link's details with yt-dlp (without downloading),
 * searches Spotify, and only accepts a result that really is the same song:
 * same title, same artist, similar length, and not a different version
 * (remix, live, sped up, and so on) unless the original is one too.
 */

const { spawn } = require('child_process');
const { getTools } = require('./tools');
const spotify = require('./spotify');

// Words that mean "a different version of the song"
const VERSION_WORDS = ['remix', 'live', 'acoustic', 'sped up', 'slowed', 'reverb', 'nightcore', 'instrumental', 'karaoke', 'cover', 'mashup', 'edit', 'bass boosted', '8d'];
const JUNK = /\b(official( music)?( video| audio| lyric video)?|lyrics?|lyric video|audio|video|visuali[sz]er|hd|hq|4k|mv|m\/v)\b/gi;

/** Lowercase, no accents, no punctuation, no "feat." part. */
function normalize(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s[-–]\s.*$/, (m) => (/(remix|live|acoustic|version|edit|remaster)/.test(m) ? m : ''))
    .replace(/[([{][^)\]}]*\b(feat|ft|with|prod)\b[^)\]}]*[)\]}]/g, ' ')
    .replace(/\b(feat|ft)\.?\s.*$/g, ' ')
    .replace(/[([{]\s*[)\]}]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function words(text) {
  return new Set(normalize(text).split(' ').filter(Boolean));
}

/** How alike two titles are, from 0 to 1 (shared words). */
function similarity(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return (2 * shared) / (A.size + B.size);
}

const versionOf = (text) => VERSION_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(String(text)));

/**
 * Splits "Artist - Title" at the first dash that isn't inside brackets, so
 * "YEAT MIX (2093 - BACKWARD)" isn't read as the artist "YEAT MIX (2093".
 * Returns null if there's no such dash.
 */
function splitArtistTitle(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth > 0) depth--;
    else if (depth === 0 && /[-–—]/.test(c) && /\s/.test(text[i - 1] || '') && /\s/.test(text[i + 1] || '')) {
      const artist = text.slice(0, i).trim();
      const title = text.slice(i + 1).trim();
      if (artist && title) return { artist, title };
    }
  }
  return null;
}

/** Best guess of artist and title from a video's details. */
function songFromInfo(info) {
  const cleanTitle = (t) =>
    String(t || '')
      .replace(/[([][^)\]]*[)\]]/g, (part) => (/official|lyric|audio|video|visuali[sz]er|\bhd\b|\bhq\b|4k|\bmv\b/i.test(part) ? '' : part))
      .replace(JUNK, '')
      .replace(/\s+/g, ' ')
      .trim();
  if (info.track && (info.artist || info.creator)) {
    return { artist: String(info.artist || info.creator).split(',')[0].trim(), title: info.track, duration: info.duration };
  }
  const title = String(info.title || '');
  const split = splitArtistTitle(title);
  if (split) return { artist: split.artist, title: cleanTitle(split.title), duration: info.duration };
  const uploader = String(info.uploader || info.channel || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  return { artist: uploader, title: cleanTitle(title), duration: info.duration };
}

/** Scores one Spotify result against the song. Returns 0 when it is not a match. */
function score(song, track) {
  const titleScore = similarity(song.title, track.name);
  const artists = track.artists.map((a) => a.name);
  const artistScore = Math.max(...artists.map((a) => similarity(song.artist, a)), similarity(song.artist, artists.join(' ')));
  // The artist may also be written into the YouTube title instead (e.g. "Song (feat. X)").
  const artistOk = artistScore >= 0.5 || artists.some((a) => normalize(song.title).includes(normalize(a)) && normalize(a).length > 2);
  if (titleScore < 0.75 || !artistOk) return 0;

  // A remix, live version, etc. must match on both sides.
  const v1 = versionOf(song.title).sort().join();
  const v2 = versionOf(track.name).sort().join();
  if (v1 !== v2) return 0;

  if (song.duration && track.duration_ms) {
    const diff = Math.abs(song.duration - track.duration_ms / 1000);
    if (diff > 10) return 0;
    return titleScore + artistScore + (1 - diff / 10) * 0.5;
  }
  return titleScore + artistScore;
}

/** Searches Spotify for the song. Resolves with the best matching track, or null. */
async function findOnSpotify(song) {
  if (!song.title) return null;
  const queries = [
    song.artist ? `track:${normalize(song.title)} artist:${normalize(song.artist)}` : null,
    `${song.artist} ${normalize(song.title)}`.trim(),
  ].filter(Boolean);
  let best = null;
  for (const q of queries) {
    for (const track of await spotify.search(q)) {
      const s = score(song, track);
      if (s > 0 && (!best || s > best.score)) best = { score: s, track };
    }
    if (best) break;
  }
  return best ? best.track : null;
}

/**
 * Reads the details of a link (or every video in a playlist) without
 * downloading anything. Resolves with [{ url, title, artist, duration, label }].
 */
async function readLink(url, { playlist = false, log = () => {} } = {}) {
  const { ytdlp } = await getTools(log);
  return new Promise((resolve, reject) => {
    const args = [url, playlist ? '--yes-playlist' : '--no-playlist', ...(playlist ? ['--playlist-end', '500'] : []), '--dump-json', '--skip-download', '--ignore-errors', '--no-warnings'];
    const child = spawn(ytdlp, args, { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', () => {
      const items = out
        .split('\n')
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => {
          try {
            const info = JSON.parse(l);
            const song = songFromInfo(info);
            return { url: info.webpage_url || info.original_url || url, label: info.title || url, ...song };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      if (items.length) resolve(items);
      else reject(new Error(err.trim().split('\n').pop() || 'Could not read that link.'));
    });
  });
}

module.exports = { readLink, findOnSpotify, songFromInfo, splitArtistTitle, score, normalize, similarity };
