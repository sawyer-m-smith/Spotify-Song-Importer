# Song Importer

A Windows desktop app that imports songs from YouTube and SoundCloud links into
your Spotify library as Local Files, and keeps that library in sync across your
computers through Supabase.

## What it does

1. **Import:** paste a link and click Import. yt-dlp downloads the audio, ffmpeg
   converts it to mp3, and the artist, title, and square cover art are written
   into the file. It lands in `Music\Spotify Imports`.
2. **Sync:** when you are logged in, every song in that folder is backed up to
   your private folder in the Supabase `songs` bucket, and any song in the cloud
   that this PC is missing is downloaded. Sync runs when the app opens, after
   you log in, after each import, every 10 minutes, and when you click Sync now.
3. **Spotify:** point Spotify at the folder once per PC (the app shows how) and
   new songs appear under Local Files.

## Run it

```
npm install
npm start
```

yt-dlp and ffmpeg are picked up from a `bin` folder in the project if it has
them. Otherwise the app downloads them once into its data folder.

## Files

| File | Job |
| --- | --- |
| `src/main/index.js` | Starts the app, the window, the tray, and background sync |
| `src/main/ipc.js` | Answers every request the window makes |
| `src/main/importer.js`, `src/main/queue.js` | Import links, playlists, audio files, and zips, one at a time |
| `src/main/library.js` | Lists songs, edits tags and cover art, deletes songs |
| `src/main/sync.js`, `src/main/syncRunner.js` | Two-way sync with Supabase, and when it runs |
| `src/main/supabase.js`, `src/main/config.js` | Supabase connection and public settings |
| `src/main/tools.js` | Finds or downloads yt-dlp and ffmpeg |
| `src/main/settings.js`, `src/main/tray.js` | Saved settings, and the system tray icon |
| `src/preload.js` | The safe bridge between the window and the main process |
| `src/renderer/` | The window: layout, look, and behavior of each tab |
| `supabase/schema.sql` | Run once in Supabase to create the songs table and storage rules |

## Limits

Spotify cannot play local files on TVs, speakers, or consoles (Spotify Connect
devices), and nothing outside Spotify can change that. Phones can play them
after downloading the playlist once while on the same Wi-Fi as a PC that has
the files. Deleting a song in the app (or from the folder) deletes it on your other PCs
at their next sync.
