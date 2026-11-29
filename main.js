const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const supabase = require('./supabase');

function createWindow() {
  const win = new BrowserWindow({
    width: 720,
    height: 560,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.loadFile('index.html');
}

ipcMain.handle('import-link', async (event, url) => {
  const ytdlp = path.join(__dirname, 'bin', 'yt-dlp.exe');
  const outputFolder = path.join(app.getPath('music'), 'Spotify Imports');
  fs.mkdirSync(outputFolder, { recursive: true });



  const args = [
    url,
    '--no-playlist',
    '-x', '--audio-format', 'mp3',
    '--ffmpeg-location', path.join(__dirname, 'bin'),
    '-o', path.join(outputFolder, '%(title)s.%(ext)s'),
  ];

  return new Promise((resolve) => {
    const child = spawn(ytdlp, args);
    child.stdout.on('data', (data) => console.log(data.toString()));
    child.stderr.on('data', (data) => console.log(data.toString()));
    child.on('close', (code) => {
      if (code === 0) resolve('Done! Saved to ' + outputFolder);
      else resolve('Something went wrong. Check the terminal.');
    });
  });
});

ipcMain.handle('login', async (event, email, password) => {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return 'Login failed: ' + error.message;
  return 'Logged in as ' + data.user.email;
});

ipcMain.handle('sync', async () => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return 'Log in first.';

  const folder = path.join(app.getPath('music'), 'Spotify Imports');
  fs.mkdirSync(folder, { recursive: true });

  const { data: cloudFiles, error } = await supabase.storage.from('songs').list(user.id, { limit: 1000 });
  if (error) return 'Could not read the cloud: ' + error.message;
  const cloudNames = cloudFiles.map((file) => file.name);

  const localNames = fs.readdirSync(folder).filter((name) => name.endsWith('.mp3'));

  let uploaded = 0;
  for (const name of localNames) {
    const cloudName = Buffer.from(name).toString('base64url');
    if (cloudNames.includes(cloudName)) continue;

    const fileData = fs.readFileSync(path.join(folder, name));
    const { error: uploadError } = await supabase.storage
      .from('songs')
      .upload(user.id + '/' + cloudName, fileData, { contentType: 'audio/mpeg' });

    if (uploadError) console.log('Upload failed for', name, uploadError.message);
    else uploaded++;
  }

  return 'Uploaded ' + uploaded + ' song(s).';
});


app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());