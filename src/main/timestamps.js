/**
 * timestamps.js
 * Reads a track list like the ones in YouTube descriptions:
 *
 *   2093
 *   0:00 If I had one
 *   3:15 Hurricane
 *   LYFESTYLE
 *   13:02 Lyfe Stealer
 *
 * and turns it into songs with a start time, a title, and (when the list has
 * header lines like "2093" or "LYFESTYLE") an album. Used by splitter.js.
 * Nothing here touches files or the network, so it is easy to test.
 */

// A time like 3:15, 03:15, or 1:02:33
const TIME = '(?:\\d{1,2}:)?\\d{1,2}:\\d{2}';

// "0:00 Title", "1. 0:00 - Title", "[0:00] Title", "0:00 - 3:15 Title"
const TIME_FIRST = new RegExp(`^(?:\\d{1,3}[.)]\\s*)?[\\[(]?(${TIME})[\\])]?(?:\\s*[-–—~]\\s*[\\[(]?${TIME}[\\])]?)?\\s*[-–—:|.)]*\\s*(.+)$`);
// "Title 0:00", "Title - 0:00", "1. Title (0:00)"
const TIME_LAST = new RegExp(`^(?:\\d{1,3}[.)]\\s*)?(.+?)\\s*[-–—|:]?\\s*[\\[(]?(${TIME})[\\])]?$`);

// Lines that introduce a track list but are not album names
const NOT_AN_ALBUM = /^(track\s*list(ing)?|tracks|songs|time\s*stamps?|chapters|setlist|contents)\s*:?$/i;

/** "1:02:33" -> 3753 seconds */
function toSeconds(text) {
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/** "3753" -> "1:02:33" (for showing times in the app) */
function formatTime(seconds) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

function parseLine(line) {
  let m = line.match(TIME_FIRST);
  if (m && /[\p{L}\p{N}]/u.test(m[2])) return { start: toSeconds(m[1]), title: m[2].trim() };
  m = line.match(TIME_LAST);
  if (m && /[\p{L}\p{N}]/u.test(m[1])) return { start: toSeconds(m[2]), title: m[1].trim() };
  return null;
}

/** A short line with no link that could be an album name like "LYFESTYLE". */
function looksLikeHeader(line) {
  return line.length <= 60 && !/https?:\/\/|www\.|@|#/i.test(line) && !NOT_AN_ALBUM.test(line) && /[\p{L}\p{N}]/u.test(line);
}

const cleanHeader = (line) => line.replace(/^[-–—=*#>\s]+|[-–—=*:\s]+$/g, '').trim();

/**
 * Finds the track list in some text. Returns [] if there isn't a usable one
 * (fewer than 2 songs, or times that don't go forward).
 * Each song: { start, title, album, artist }
 */
function parseTimestamps(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());
  const entries = [];
  let pendingHeader = null; // the last header line seen right before a song

  for (const line of lines) {
    if (!line) continue;
    const entry = parseLine(line);
    if (entry) {
      entries.push({ ...entry, header: pendingHeader });
      pendingHeader = null;
    } else {
      pendingHeader = looksLikeHeader(line) ? cleanHeader(line) || null : null;
    }
  }

  // Keep the longest run where the times keep going forward. This drops
  // stray times in other parts of the description ("best part at 2:13").
  let best = [];
  let run = [];
  for (const entry of entries) {
    if (run.length && entry.start <= run[run.length - 1].start) {
      if (run.length > best.length) best = run;
      run = [];
    }
    run.push(entry);
  }
  if (run.length > best.length) best = run;
  if (best.length < 2) return [];

  // Album headers only count when the list really is grouped by them: at
  // least one header inside the list, not just a line of text above it.
  const grouped = best.slice(1).some((e) => e.header);
  let album = null;
  const songs = best.map((e) => {
    if (grouped && e.header) album = e.header;
    return { start: e.start, title: e.title, album: grouped ? album : null, artist: null };
  });

  // Compilations often write "Artist - Song". Split those when most lines do.
  const dashed = songs.filter((s) => /\s[-–—]\s/.test(s.title));
  if (dashed.length >= Math.ceil(songs.length * 0.6)) {
    for (const s of dashed) {
      const [artist, ...rest] = s.title.split(/\s[-–—]\s/);
      s.artist = artist.trim();
      s.title = rest.join(' - ').trim();
    }
  }
  return songs;
}

/**
 * Adds an end time to every song: the next song's start, and the video's
 * length for the last one. Drops songs under minLength seconds.
 */
function withEnds(songs, duration, minLength = 5) {
  return songs
    .map((s, i) => ({ ...s, end: i + 1 < songs.length ? songs[i + 1].start : duration }))
    .filter((s) => s.end && s.end - s.start >= minLength);
}

module.exports = { parseTimestamps, withEnds, toSeconds, formatTime };
