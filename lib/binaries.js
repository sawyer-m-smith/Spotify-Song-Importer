// Finds (or downloads) yt-dlp.exe and ffmpeg.exe.
// During development the project's bin folder is used if it has them.
// On any other PC they are downloaded once into the app's data folder,
// so a friend can install the app without setting anything up.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const FFMPEG_ZIP_URL =
  'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';

function hasAll(dir) {
  return ['yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe'].every((f) => fs.existsSync(path.join(dir, f)));
}

function download(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 10) return reject(new Error('Too many redirects'));
    https
      .get(url, { headers: { 'User-Agent': 'spotify-song-importer' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(download(res.headers.location, dest, onProgress, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Download failed (${res.statusCode})`));
        }
        const total = Number(res.headers['content-length']) || 0;
        let got = 0;
        let lastPct = -1;
        const tmp = dest + '.part';
        const file = fs.createWriteStream(tmp);
        res.on('data', (chunk) => {
          got += chunk.length;
          const pct = total ? Math.floor((got / total) * 100) : -1;
          if (pct !== lastPct && pct % 10 === 0) {
            lastPct = pct;
            onProgress(pct);
          }
        });
        res.pipe(file);
        file.on('finish', () =>
          file.close(() => {
            fs.renameSync(tmp, dest);
            resolve(dest);
          })
        );
        file.on('error', reject);
      })
      .on('error', reject);
  });
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout.trim())
    );
  });
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name) {
      return p;
    }
  }
  return null;
}

async function ensureBinaries({ projectBin, userBin, log }) {
  const binDir = hasAll(projectBin) ? projectBin : userBin;
  fs.mkdirSync(binDir, { recursive: true });

  const ytdlp = path.join(binDir, 'yt-dlp.exe');
  if (!fs.existsSync(ytdlp)) {
    log('Downloading yt-dlp (first run only)...');
    await download(YTDLP_URL, ytdlp, (p) => p >= 0 && log(`yt-dlp ${p}%`));
  }

  if (!fs.existsSync(path.join(binDir, 'ffmpeg.exe')) || !fs.existsSync(path.join(binDir, 'ffprobe.exe'))) {
    log('Downloading ffmpeg (first run only, about 100 MB)...');
    const zip = path.join(binDir, 'ffmpeg.zip');
    await download(FFMPEG_ZIP_URL, zip, (p) => p >= 0 && log(`ffmpeg ${p}%`));
    log('Unpacking ffmpeg...');
    const extractDir = path.join(binDir, 'ffmpeg-extract');
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir);
    // tar.exe comes with Windows 10 and 11 and can open zip files.
    await run('tar', ['-xf', zip, '-C', extractDir]);
    for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
      const found = findFile(extractDir, exe);
      if (!found) throw new Error(`${exe} was not in the ffmpeg download`);
      fs.copyFileSync(found, path.join(binDir, exe));
    }
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(zip, { force: true });
  }

  // YouTube changes often and old yt-dlp versions stop working, so update it.
  try {
    const out = await run(ytdlp, ['-U']);
    log(out.split('\n').pop());
  } catch (e) {
    log('Could not update yt-dlp: ' + e.message);
  }

  return { ytdlp, binDir };
}

module.exports = { ensureBinaries };
