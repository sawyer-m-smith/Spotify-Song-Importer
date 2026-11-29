/**
 * tools.js
 * Finds (or downloads) the two programs that do the heavy lifting:
 *   - yt-dlp: downloads audio from YouTube, SoundCloud, and many other sites
 *   - ffmpeg: converts audio to mp3 and handles cover images
 *
 * On Windows the app looks in the project's bin folder first (handy while
 * developing). Otherwise it downloads both once into the app's data folder,
 * so nobody has to install anything by hand. On other systems (only used for
 * development and testing) it uses the versions installed on the computer.
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const isWindows = process.platform === 'win32';

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const FFMPEG_ZIP_URL =
  'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';

let toolsPromise = null;

/** Runs a program and resolves with its output. */
function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).toString().trim())) : resolve(stdout.toString().trim())
    );
  });
}

/** Downloads a file, following redirects, reporting progress in 10% steps. */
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
        let received = 0;
        let lastStep = -1;
        const tmp = dest + '.part';
        const file = fs.createWriteStream(tmp);
        res.on('data', (chunk) => {
          received += chunk.length;
          const step = total ? Math.floor((received / total) * 10) : -1;
          if (step > lastStep) {
            lastStep = step;
            onProgress(step * 10);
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

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name) {
      return full;
    }
  }
  return null;
}

const hasAll = (dir) => ['yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe'].every((f) => fs.existsSync(path.join(dir, f)));

async function setUpWindowsTools(log) {
  const projectBin = path.join(app.getAppPath(), 'bin');
  const binDir = hasAll(projectBin) ? projectBin : path.join(app.getPath('userData'), 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const ytdlp = path.join(binDir, 'yt-dlp.exe');
  if (!fs.existsSync(ytdlp)) {
    log('Downloading yt-dlp (first run only)...');
    await download(YTDLP_URL, ytdlp, (p) => p >= 0 && log(`yt-dlp ${p}%`));
  }

  const ffmpeg = path.join(binDir, 'ffmpeg.exe');
  if (!fs.existsSync(ffmpeg) || !fs.existsSync(path.join(binDir, 'ffprobe.exe'))) {
    log('Downloading ffmpeg (first run only, about 100 MB)...');
    const zip = path.join(binDir, 'ffmpeg.zip');
    await download(FFMPEG_ZIP_URL, zip, (p) => p >= 0 && log(`ffmpeg ${p}%`));
    log('Unpacking ffmpeg...');
    const extractDir = path.join(binDir, 'ffmpeg-extract');
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir);
    await run('tar', ['-xf', zip, '-C', extractDir]); // tar.exe ships with Windows 10 and 11
    for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
      const found = findFile(extractDir, exe);
      if (!found) throw new Error(`${exe} was not in the ffmpeg download`);
      fs.copyFileSync(found, path.join(binDir, exe));
    }
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(zip, { force: true });
  }

  // YouTube changes often and old yt-dlp versions stop working, so keep it current.
  try {
    log(String(await run(ytdlp, ['-U'])).split('\n').pop());
  } catch (err) {
    log('Could not update yt-dlp: ' + err.message);
  }

  return { ytdlp, ffmpeg, ffmpegDir: binDir };
}

/** Resolves with { ytdlp, ffmpeg, ffmpegDir }. Sets things up only once. */
function getTools(log = () => {}) {
  if (!toolsPromise) {
    const setUp = isWindows
      ? setUpWindowsTools(log)
      : Promise.resolve({ ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg', ffmpegDir: null });
    toolsPromise = setUp.catch((err) => {
      toolsPromise = null; // let the next attempt try again
      throw err;
    });
  }
  return toolsPromise;
}

module.exports = { getTools, run };
