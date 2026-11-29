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


app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());