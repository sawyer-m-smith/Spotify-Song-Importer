/**
 * importer.js
 * Turns links and files into tagged mp3s in your library.
 *
 *   importUrl   - a YouTube/SoundCloud/etc. link (one song or a whole playlist)
 *   importFile  - an audio file from your computer (mp3, m4a, wav, flac, ...)
 *   expandZip   - unpacks a zip and returns the audio files inside it
 *
 * For links, yt-dlp downloads the audio, ffmpeg converts it to mp3, and the
 * artist, title, and square cover art are written into the file.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const NodeID3 = require('node-id3');
const { getTools, run } = require('./tools');
const library = require('./library');
const { AUDIO_EXTENSIONS } = require('./config');

// Removes things like "(Official Video)" or "[Lyrics]" from titles (any letter case).
const JUNK_IN_TITLE =
  '(?i)\\s*[\\(\\[][^\\)\\]]*\\b(official|lyrics?|audio|video|visuali[sz]er|hd|hq|4k|music video)\\b[^\\)\\]]*[\\)\\]]';

function ytdlpArgs(url, outDir, ffmpegDir, { playlist }) {
  return [
    url,
    playlist ? '--yes-playlist' : '--no-playlist',
    ...(playlist ? ['--playlist-end', '500'] : []), // a safety limit for huge playlists
    '--newline',
    '--windows-filenames',
    '--no-overwrites',
    '--ignore-errors', // one broken video should not stop a whole playlist
    ...(ffmpegDir ? ['--ffmpeg-location', ffmpegDir] : []),

    // Audio: best quality mp3
    '-x', '--audio-format', 'mp3', '--audio-quality', '0',
    // 44,100 samples per second: Spotify's desktop app won't play 48,000 mp3s
    '--ppa', 'ExtractAudio:-ar 44100',

    // Tags: artist falls back to the uploader; "Artist - Song" titles are split
    '--embed-metadata',
    '--parse-metadata', '%(artist,creator,uploader)s:%(artist)s',
    '--parse-metadata', 'title:%(artist)s - %(title)s',
    '--replace-in-metadata', 'title', JUNK_IN_TITLE, '',
    '--replace-in-metadata', 'artist', ' - Topic$', '',

    // Cover art: the thumbnail, converted to jpg and cropped square
    '--embed-thumbnail', '--convert-thumbnails', 'jpg',
    '--ppa', "ThumbnailsConvertor+ffmpeg_o:-c:v mjpeg -vf crop=\"'if(gt(ih,iw),iw,ih)':'if(gt(iw,ih),ih,iw)'\"",

    // File name: "Artist - Title.mp3"
    '-o', path.join(outDir, '%(artist)s - %(title)s.%(ext)s'),

    // Lines we pick out of the output to track progress and results
    '--progress-template', 'download:PROGRESS %(progress._percent_str)s',
    '--print', 'after_move:FINAL %(filepath)s',
  ];
}

/** Turns yt-dlp's long error messages into something short and readable. */
function friendlyError(text) {
  const t = String(text);
  if (/Video unavailable|has been removed|does not exist|404/i.test(t)) return 'This video is unavailable or was removed.';
  if (/Private video/i.test(t)) return 'This video is private.';
  if (/Sign in to confirm|age-restricted|confirm your age|not a bot/i.test(t)) return 'YouTube wants a sign-in for this one. Try another link to the same song.';
  if (/Unsupported URL/i.test(t)) return 'That site or link type is not supported.';
  if (/Unable to download|timed out|getaddrinfo|connect|network/i.test(t)) return 'Could not reach the site. Check your internet connection and try again.';
  return t.replace(/^\[[^\]]+\]\s*[^:]*:\s*/, '').split(/;|\(caused by|please report/i)[0].trim().slice(0, 160);
}

/**
 * Downloads one link. onUpdate receives { percent, detail } as it goes.
 * Resolves with the list of new file names (more than one for playlists).
 */
async function importUrl(url, { playlist = false, onUpdate = () => {}, log = () => {} } = {}) {
  const { ytdlp, ffmpegDir } = await getTools(log);
  const outDir = library.libraryDir();

  return new Promise((resolve, reject) => {
    const child = spawn(ytdlp, ytdlpArgs(url, outDir, ffmpegDir, { playlist }), { windowsHide: true });
    const saved = [];
    let lastError = '';
    let itemText = '';

    const handle = (chunk) => {
      for (const raw of chunk.toString().split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('PROGRESS')) {
          const percent = parseFloat(line.slice(8));
          if (!isNaN(percent)) onUpdate({ percent, detail: itemText });
        } else if (line.startsWith('FINAL ')) {
          saved.push(path.basename(line.slice(6).trim()));
        } else {
          const item = line.match(/Downloading item (\d+) of (\d+)/);
          if (item) {
            itemText = `Song ${item[1]} of ${item[2]}`;
            onUpdate({ percent: 0, detail: itemText });
          }
          if (line.startsWith('ERROR')) lastError = line.replace(/^ERROR:\s*/, '');
          log(line);
        }
      }
    };

    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', reject);
    child.on('close', (code) => {
      if (saved.length) resolve(saved); // a playlist can partly succeed
      else if (code === 0) reject(new Error('Nothing new was downloaded (it may already be in your library).'));
      else reject(new Error(friendlyError(lastError || `yt-dlp stopped with code ${code}`)));
    });
  });
}

/** Adds title/artist from the file name to an mp3 that has none. */
function fillMissingTags(file) {
  const tags = library.readTags(file);
  if (tags.title) return;
  const guess = library.guessFromName(path.basename(file));
  NodeID3.update({ title: guess.title, ...(guess.artist && !tags.artist ? { artist: guess.artist } : {}) }, file);
}

/** Copies or converts one audio file into the library. Resolves with its new name. */
async function importFile(sourcePath, { log = () => {} } = {}) {
  const ext = path.extname(sourcePath).toLowerCase();
  if (!AUDIO_EXTENSIONS.includes(ext)) throw new Error(`${path.basename(sourcePath)} is not an audio file.`);

  const dir = library.libraryDir();
  const base = library.safeFileName(path.basename(sourcePath, path.extname(sourcePath)));
  const name = library.uniqueName(dir, base);
  const dest = path.join(dir, name);
  const tmp = dest + '.part';

  if (ext === '.mp3') {
    fs.copyFileSync(sourcePath, tmp);
  } else {
    const { ffmpeg } = await getTools(log);
    const common = ['-y', '-loglevel', 'error', '-i', sourcePath];
    const audio = ['-codec:a', 'libmp3lame', '-q:a', '0', '-ar', '44100', '-map_metadata', '0', '-id3v2_version', '3', '-f', 'mp3'];
    try {
      // Keep embedded cover art if the file has some
      await run(ffmpeg, [...common, '-map', '0:a:0', '-map', '0:v:0?', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', ...audio, tmp]);
    } catch {
      await run(ffmpeg, [...common, '-map', '0:a:0', ...audio, tmp]);
    }
  }
  fs.renameSync(tmp, dest);
  fillMissingTags(dest);
  return name;
}

/**
 * Unpacks the audio files from a zip into a temporary folder and returns
 * their paths. Only the file names inside the zip are used, never its
 * folders, so a zip can't write anywhere else on your PC.
 */
function expandZip(zipPath) {
  const zip = new AdmZip(zipPath);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'song-import-'));
  const files = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const base = path.basename(entry.entryName.replace(/\\/g, '/'));
    if (!base || base.startsWith('.') || entry.entryName.includes('__MACOSX')) continue;
    if (!AUDIO_EXTENSIONS.includes(path.extname(base).toLowerCase())) continue;
    let target = path.join(outDir, base);
    for (let n = 2; fs.existsSync(target); n++) target = path.join(outDir, `${n}-${base}`);
    fs.writeFileSync(target, entry.getData());
    files.push(target);
  }
  return { files, cleanup: () => fs.rmSync(outDir, { recursive: true, force: true }) };
}

// YouTube "Mix" and radio links (list=RD...) never end, so they always count
// as just the one video, even with "Import whole playlists" on.
const isMixUrl = (url) => /[?&]list=RD/.test(url) || /[?&]start_radio=1/.test(url);
const isPlaylistUrl = (url) => !isMixUrl(url) && /[?&]list=|\/playlist|\/sets\//i.test(url);

module.exports = { importUrl, importFile, expandZip, isPlaylistUrl, ytdlpArgs, friendlyError };
