/**
 * repair.js
 * Spotify's desktop app often won't play mp3s recorded at 48,000 samples per
 * second (it shows them gray). YouTube audio is 48,000, so older versions of
 * this app saved songs that way. New imports are saved at 44,100 (CD
 * quality), and this file converts any older songs to match.
 *
 * Checking a song only reads the first few kilobytes, so it's quick to run
 * on every start and after a sync brings in songs from another PC.
 */

const fs = require('fs');
const path = require('path');
const { getTools, run } = require('./tools');

const GOOD_RATE = 44100;
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }; // by MPEG version bits

/** Reads the sample rate from an mp3's first audio frame. Returns null if it can't tell. */
function sampleRate(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(10);
    fs.readSync(fd, head, 0, 10, 0);
    let start = 0;
    if (head.toString('latin1', 0, 3) === 'ID3') {
      // Skip the tag: its size is stored 7 bits per byte ("syncsafe")
      const size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9];
      start = 10 + size + (head[5] & 0x10 ? 10 : 0);
    }
    const buf = Buffer.alloc(64 * 1024);
    const read = fs.readSync(fd, buf, 0, buf.length, start);
    for (let i = 0; i + 4 <= read; i++) {
      if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
      const version = (buf[i + 1] >> 3) & 3;
      const layer = (buf[i + 1] >> 1) & 3;
      const bitrate = buf[i + 2] >> 4;
      const rateIndex = (buf[i + 2] >> 2) & 3;
      if (version === 1 || layer === 0 || bitrate === 0 || bitrate === 15 || rateIndex === 3) continue; // not a real frame
      return RATES[version][rateIndex];
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Re-encodes one mp3 at 44,100, keeping its tags and cover art. */
async function resample(ffmpeg, file) {
  const tmp = file + '.part';
  try {
    await run(ffmpeg, [
      '-y', '-loglevel', 'error', '-i', file,
      '-map', '0:a:0', '-map', '0:v?', '-c:v', 'copy', '-disposition:v', 'attached_pic',
      '-c:a', 'libmp3lame', '-q:a', '0', '-ar', String(GOOD_RATE),
      '-map_metadata', '0', '-id3v2_version', '3', '-f', 'mp3', tmp,
    ]);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

let running = null;

/**
 * Converts every song in these folders that isn't at 44,100.
 * Returns how many were fixed. Only one repair runs at a time.
 */
function fixSampleRates(folders, log = () => {}) {
  if (running) return running;
  running = (async () => {
    const todo = [];
    for (const dir of folders) {
      if (!dir || !fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!name.toLowerCase().endsWith('.mp3')) continue;
        const rate = sampleRate(path.join(dir, name));
        if (rate && rate !== GOOD_RATE) todo.push(path.join(dir, name));
      }
    }
    if (!todo.length) return 0;
    log(`Converting ${todo.length} song(s) to 44,100 Hz so Spotify can play them...`);
    const { ffmpeg } = await getTools(log);
    let fixed = 0;
    for (const file of todo) {
      try {
        await resample(ffmpeg, file);
        fixed++;
      } catch (err) {
        log(`Could not convert ${path.basename(file)}: ${err.message}`);
      }
    }
    log(`Converted ${fixed} song(s). If any still look gray, fully quit and reopen Spotify.`);
    return fixed;
  })().finally(() => (running = null));
  return running;
}

module.exports = { sampleRate, fixSampleRates, GOOD_RATE };
