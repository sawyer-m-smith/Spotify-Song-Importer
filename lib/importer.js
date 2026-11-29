// Runs yt-dlp to download one link, convert it to mp3 (yt-dlp uses ffmpeg
// for that), write artist and title tags, and embed square cover art.
const { spawn } = require('child_process');
const path = require('path');

// Words like "(Official Video)" that we strip from song titles.
const JUNK_IN_TITLE =
  '(?i)\\s*[\\(\\[][^\\)\\]]*\\b(official|lyrics?|audio|video|visuali[sz]er|hd|hq|4k|music video)\\b[^\\)\\]]*[\\)\\]]';

function buildArgs(url, outDir, binDir) {
  return [
    url,
    '--no-playlist',
    '--newline',
    '--windows-filenames',
    '--no-overwrites',
    '--ffmpeg-location', binDir,

    // Audio: best quality mp3
    '-x', '--audio-format', 'mp3', '--audio-quality', '0',

    // Tags: artist falls back to the uploader; a title like "Artist - Song"
    // is split so the artist and title come out right.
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

    // Machine-readable lines we can pick out of the output
    '--progress-template', 'download:PROGRESS %(progress._percent_str)s',
    '--print', 'after_move:FINAL %(filepath)s',
  ];
}

function importLink({ url, outDir, ytdlp, binDir, onLog, onProgress }) {
  return new Promise((resolve, reject) => {
    const child = spawn(ytdlp, buildArgs(url, outDir, binDir), { windowsHide: true });
    let finalPath = null;
    let lastError = '';

    const handle = (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        const text = line.trim();
        if (!text) continue;
        if (text.startsWith('PROGRESS')) {
          const pct = parseFloat(text.slice(8));
          if (!isNaN(pct)) onProgress(pct);
        } else if (text.startsWith('FINAL ')) {
          finalPath = text.slice(6).trim();
        } else {
          if (text.startsWith('ERROR')) lastError = text;
          onLog(text);
        }
      }
    };

    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(finalPath);
      else reject(new Error(lastError || `yt-dlp stopped with code ${code}`));
    });
  });
}

module.exports = { importLink, buildArgs };
