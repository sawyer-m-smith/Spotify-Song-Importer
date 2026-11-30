/**
 * splitter.js
 * Splits one long video (a full album, a mixtape, a DJ set) into separate
 * songs. It finds where each song starts in this order:
 *
 *   1. Timestamps you pasted in the app
 *   2. Timestamps in the video's description (header lines such as
 *      "LYFESTYLE" between them become the album name)
 *   3. The video's chapters (the sections on YouTube's progress bar)
 *   4. Quiet gaps in the audio, if the video has no track list at all
 *
 * The audio is downloaded once, then ffmpeg cuts out each song and saves it
 * as its own tagged mp3 with the video's cover art.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getTools, run } = require('./tools');
const library = require('./library');
const { songFromInfo, splitArtistTitle } = require('./matcher');
const { parseTimestamps, withEnds, formatTime } = require('./timestamps');
const { friendlyError } = require('./importer');

/** Runs a program and collects everything it prints. */
function capture(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/** Reads a video's details (title, description, chapters, length) without downloading it. */
async function readInfo(url, log) {
  const { ytdlp } = await getTools(log);
  const { code, out, err } = await capture(ytdlp, [url, '--no-playlist', '--dump-single-json', '--skip-download', '--no-warnings']);
  if (code !== 0 || !out.trim().startsWith('{')) {
    const last = err.trim().split('\n').pop() || 'Could not read that link.';
    throw new Error(friendlyError(last.replace(/^ERROR:\s*/, '')));
  }
  return JSON.parse(out);
}

/**
 * The artist to use for songs that don't name one. Tries "Artist - Album",
 * then a name in front of words like "unreleased" or "mix" (so
 * "YEAT UNRELEASED MIX" gives "Yeat"), then the channel name.
 */
function artistForSplit(info) {
  const title = String(info.title || '');
  if (!(info.track && (info.artist || info.creator)) && !splitArtistTitle(title)) {
    const m = title.match(
      /^\s*([^()[\]\-–—|:]+?)(?:'s)?\s+(?:(?:best|greatest|all|top|new|old|rare|every)\s+)?(?:unreleased|leaks?|leaked|snippets?|mix|mixtape|full\s+(?:album|ep|mixtape|tape|project)|album|ep|compilation|discography|songs|tracks|tape|playlist)\b/i
    );
    const name = m && m[1].trim();
    if (name && name.split(/\s+/).length <= 4) {
      const allCaps = name === name.toUpperCase() && /[A-Z]/.test(name);
      return allCaps ? name.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : name;
    }
  }
  return songFromInfo(info).artist || '';
}

/** The album name to use when the track list has no album headers. */
function albumFromTitle(info) {
  return songFromInfo(info)
    .title.replace(/[([]?\b(full\s+(album|ep|mixtape|tape)|complete\s+album|all\s+songs|full\s+project)\b[)\]]?/gi, '')
    .replace(/\s+[-–—|]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Works out where the songs are from pasted text, the description, or chapters. */
function planFromInfo(info, pasted) {
  const duration = info.duration;
  const tryText = (text, method) => {
    const songs = withEnds(parseTimestamps(text), duration);
    return songs.length >= 2 ? { songs, method } : null;
  };

  if (pasted && pasted.trim()) {
    const plan = tryText(pasted, 'your timestamps');
    if (!plan) throw new Error('Could not read those timestamps. Put one song per line, like "3:15 Song name".');
    return plan;
  }
  const fromDescription = tryText(info.description, 'the description');
  const chapters = (info.chapters || []).filter((c) => c.title && c.end_time - c.start_time >= 5);

  // Chapters are usually made from the description, so prefer the
  // description (it keeps album headers) unless the chapters have more songs.
  if (fromDescription && fromDescription.songs.length >= chapters.length) return fromDescription;
  if (chapters.length >= 2) {
    const songs = chapters.map((c) => ({ start: c.start_time, end: c.end_time, title: c.title, album: null, artist: null }));
    return { songs, method: 'the video chapters' };
  }
  return fromDescription;
}

/** Finds quiet gaps in the audio and cuts there. Last resort when there is no track list. */
async function planFromSilence(sourceFile, info, ffmpeg) {
  const { err } = await capture(ffmpeg, ['-hide_banner', '-nostats', '-i', sourceFile, '-af', 'silencedetect=noise=-35dB:d=1.2', '-f', 'null', '-']);
  const starts = [...err.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...err.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  const durationMatch = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const duration = info.duration || (durationMatch ? +durationMatch[1] * 3600 + +durationMatch[2] * 60 + +durationMatch[3] : 0);

  const cuts = [0];
  starts.forEach((s, i) => {
    const middle = ends[i] ? (s + ends[i]) / 2 : s;
    // Songs shorter than 45 seconds are more likely a quiet moment than a new song
    if (middle - cuts[cuts.length - 1] >= 45 && duration - middle >= 45) cuts.push(middle);
  });
  if (cuts.length < 2) return null;

  const name = albumFromTitle(info) || 'Part';
  const songs = cuts.map((start, i) => ({ start, title: `${name} (Part ${i + 1})`, album: null, artist: null }));
  return { songs: withEnds(songs, duration), method: 'quiet gaps in the audio' };
}

/** Downloads just the audio and the thumbnail into a temporary folder. */
async function downloadSource(url, dir, { onPercent, log }) {
  const { ytdlp, ffmpegDir } = await getTools(log);
  const args = [
    url, '--no-playlist', '--newline', '--no-warnings',
    ...(ffmpegDir ? ['--ffmpeg-location', ffmpegDir] : []),
    '-f', 'bestaudio/best',
    '--write-thumbnail', '--convert-thumbnails', 'jpg',
    '-o', path.join(dir, 'source.%(ext)s'),
    '--progress-template', 'download:PROGRESS %(progress._percent_str)s',
    '--print', 'after_move:FINAL %(filepath)s',
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(ytdlp, args, { windowsHide: true });
    let file = null;
    let lastError = '';
    const handle = (chunk) => {
      for (const raw of chunk.toString().split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('PROGRESS')) {
          const percent = parseFloat(line.slice(8));
          if (!isNaN(percent)) onPercent(percent);
        } else if (line.startsWith('FINAL ')) {
          file = line.slice(6).trim();
        } else {
          if (line.startsWith('ERROR')) lastError = line.replace(/^ERROR:\s*/, '');
          log(line);
        }
      }
    };
    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', reject);
    child.on('close', (code) => {
      if (file && fs.existsSync(file)) {
        const thumb = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.jpg'));
        resolve({ file, thumbnail: thumb ? path.join(dir, thumb) : null });
      } else {
        reject(new Error(friendlyError(lastError || `yt-dlp stopped with code ${code}`)));
      }
    });
  });
}

/** Cuts one song out of the source file and saves it as a tagged mp3. */
async function cutSong(ffmpeg, sourceFile, coverFile, song, outFile) {
  const tags = { title: song.title, artist: song.artist, album: song.album, album_artist: song.artist, track: song.track };
  const metadata = Object.entries(tags)
    .filter(([, v]) => v)
    .flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
  const cover = coverFile
    ? ['-i', coverFile, '-map', '0:a:0', '-map', '1:v:0', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic']
    : ['-map', '0:a:0'];
  await run(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-ss', String(song.start), '-i', sourceFile,
    ...cover,
    '-t', String(song.end - song.start),
    '-map_metadata', '-1',
    '-c:a', 'libmp3lame', '-q:a', '0', '-ar', '44100', // Spotify won't play 48,000 mp3s
    '-id3v2_version', '3', ...metadata,
    '-f', 'mp3', outFile,
  ]);
}

/** Numbers songs inside each album (or across the whole video if there are no albums). */
function numberTracks(songs) {
  const counts = {};
  songs.forEach((s) => (counts[s.album || ''] = (counts[s.album || ''] || 0) + 1));
  const seen = {};
  songs.forEach((s) => {
    const key = s.album || '';
    seen[key] = (seen[key] || 0) + 1;
    s.track = `${seen[key]}/${counts[key]}`;
  });
}

/**
 * Splits a video into songs and saves them to the library.
 *   timestamps  - optional pasted track list (wins over everything else)
 *   handledElsewhere(song) - optional; return true to skip a song (used for
 *                 "Use Spotify's version" so songs Spotify has aren't cut)
 *   onUpdate({ percent, detail })
 * Resolves with { saved: [file names], method }.
 */
async function splitUrl(url, { timestamps = '', handledElsewhere = null, onUpdate = () => {}, log = () => {} } = {}) {
  const { ffmpeg } = await getTools(log);
  onUpdate({ percent: 0, detail: 'Reading video...' });
  const info = await readInfo(url, log);

  // Fill in the artist and album for every song
  const fallbackArtist = artistForSplit(info);
  const fallbackAlbum = albumFromTitle(info);
  const finish = (plan) => {
    plan.songs.forEach((s) => {
      s.artist = s.artist || fallbackArtist;
      s.album = s.album || fallbackAlbum;
    });
    numberTracks(plan.songs);
    return plan;
  };

  let plan = planFromInfo(info, timestamps);
  if (plan) {
    finish(plan);
    log(`Splitting "${info.title}" into ${plan.songs.length} songs using ${plan.method}.`);
  }

  // With "Use Spotify's version", songs Spotify has are added there instead
  let toCut = plan ? plan.songs : null;
  if (plan && handledElsewhere) {
    toCut = [];
    for (const [i, song] of plan.songs.entries()) {
      onUpdate({ percent: 0, detail: `Checking Spotify: song ${i + 1} of ${plan.songs.length}` });
      if (!(await handledElsewhere(song))) toCut.push(song);
    }
    if (!toCut.length) return { saved: [], method: plan.method };
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'song-split-'));
  try {
    const source = await downloadSource(url, tmp, {
      log,
      onPercent: (p) => onUpdate({ percent: p * 0.5, detail: `Downloading full video ${Math.round(p)}%` }),
    });

    if (!plan) {
      onUpdate({ percent: 50, detail: 'No track list found, listening for gaps between songs...' });
      plan = await planFromSilence(source.file, info, ffmpeg);
      if (!plan) {
        throw new Error('This video has no timestamps or chapters, and no clear gaps between songs. Paste the timestamps in the box to split it.');
      }
      finish(plan);
      toCut = plan.songs;
      log(`Splitting "${info.title}" into ${plan.songs.length} songs using ${plan.method}.`);
    }

    // One square cover for every song
    let coverFile = null;
    if (source.thumbnail) {
      try {
        coverFile = path.join(tmp, 'cover-square.jpg');
        fs.writeFileSync(coverFile, await library.makeCoverJpg(source.thumbnail));
      } catch (err) {
        log(`Could not make the cover art: ${err.message}`);
        coverFile = null;
      }
    }

    const dir = library.libraryDir();
    const saved = [];
    for (const [i, song] of toCut.entries()) {
      onUpdate({ percent: 50 + (i / toCut.length) * 50, detail: `Cutting song ${i + 1} of ${toCut.length}: ${song.title}` });
      const base = library.safeFileName(song.artist ? `${song.artist} - ${song.title}` : song.title);
      if (fs.existsSync(path.join(dir, base + '.mp3'))) {
        log(`Skipped ${base}.mp3, it is already in your library.`);
        continue;
      }
      const name = library.uniqueName(dir, base);
      const part = path.join(dir, name + '.part');
      try {
        await cutSong(ffmpeg, source.file, coverFile, song, part);
        fs.renameSync(part, path.join(dir, name));
        saved.push(name);
        log(`Saved ${name} (${formatTime(song.start)} to ${formatTime(song.end)})`);
      } catch (err) {
        fs.rmSync(part, { force: true });
        log(`Could not cut ${song.title}: ${err.message}`);
      }
    }
    if (!saved.length && toCut.length) throw new Error('No new songs were saved (they may already be in your library).');
    return { saved, method: plan.method };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { splitUrl, artistForSplit, planFromInfo, planFromSilence, albumFromTitle, numberTracks, cutSong };
