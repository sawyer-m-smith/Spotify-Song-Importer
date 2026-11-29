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
| `main.js` | Starts the app, opens the window, handles every request from it |
| `preload.js` | The safe bridge that lets the window ask main.js for things |
| `index.html`, `styles.css`, `renderer.js` | The window: layout, look, and clicks |
| `supabase.js` | Connection to Supabase, and keeps you logged in between launches |
| `lib/importer.js` | Runs yt-dlp with the right options for mp3, tags, and cover art |
| `lib/sync.js` | Compares the local folder with the cloud and fills the gaps |
| `lib/binaries.js` | Finds or downloads yt-dlp and ffmpeg |

## Limits

Spotify cannot play local files on TVs, speakers, or consoles (Spotify Connect
devices), and nothing outside Spotify can change that. Phones can play them
after downloading the playlist once while on the same Wi-Fi as a PC that has
the files. Deleting a song is not synced yet: delete it from the folder and
from the Supabase bucket.
