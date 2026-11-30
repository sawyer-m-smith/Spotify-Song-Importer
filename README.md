# Song Importer

A Windows app that brings songs from YouTube, SoundCloud, and your own files
into Spotify, and keeps your library the same on every PC you use.

- **Import** links (one song or whole playlists), audio files, or zips. Every
  song becomes an mp3 with the right title, artist, and square cover art.
- **Split** one long video (a full album or mixtape) into separate songs, using
  its timestamps, chapters, or timestamps you paste. Album headers in the
  track list become each song's album.
- **Use Spotify's own version** when a song is already on Spotify (optional).
  It is added to your chosen playlist instead of downloaded, so it plays
  everywhere, even on a TV or speaker.
- **Edit** titles, artists, albums, and covers in the Library tab.
- **Friends**: people who follow each other on Spotify and both use the app
  are linked automatically (or add a friend by code). Shared collections put
  the same songs on everyone's PC.
- **Sync** your library through Supabase. Adding, editing, or deleting a song
  on one PC does the same on the others.
- **Runs in the background** from the system tray, can start with Windows, and
  **updates itself** when a new version is released.

Personal project for Sawyer and a friend.

## Using the app

1. Install it from the latest release (see [Releasing](#releasing-a-new-version)).
   Windows may say "Windows protected your PC" because the installer is not
   signed: click **More info**, then **Run anyway**.
2. Log in, create an account, or choose **Use without an account** (no sync).
3. Show the songs in Spotify, once per PC:
   Spotify **Settings** > turn on **Show Local Files** > turn off **Downloads**
   and **Music Library** > **Add a source** > choose the library folder
   (`Music\Spotify Imports` unless you changed it). The Library tab shows
   these steps with a button that copies the folder path, and the **Help** tab
   has picture guides for this PC, phones, other PCs, and TVs.

### Good to know

- Spotify cannot play local files on TVs, speakers, or consoles. That is why
  the "Use Spotify's version" option exists.
- Phones can play local files after downloading the playlist once while on
  the same Wi-Fi as a PC that has them (needs Spotify Premium).
- Each account has its own private library. Supabase's free plan includes
  1 GB of storage, roughly 100 to 150 songs at top quality.

## Developing

You need Node.js 22 or newer and Git.

```
npm install
npm start
```

- yt-dlp and ffmpeg download automatically on first launch. While developing,
  you can put `yt-dlp.exe`, `ffmpeg.exe`, and `ffprobe.exe` in a `bin` folder
  in the project to skip that. `bin` is ignored by Git.
- Open the window's developer tools with **Ctrl+Shift+I**.
- `npm run dist` builds the installer into `dist` without publishing it.

### One-time setup

**Supabase** (accounts and sync): in the Supabase dashboard, open the
**SQL Editor** and run [`supabase/schema.sql`](supabase/schema.sql). It
creates the `songs` table, the private `songs` storage bucket, and the rules
that keep each person's songs private. For friends to sign up without an
email link, turn off **Confirm email** under Authentication > Sign In /
Providers > Email.

**Friends** (optional): run [`supabase/friends.sql`](supabase/friends.sql) in
the SQL Editor too. It adds friend codes, friendships, and shared collections
(the `shared` storage bucket), with rules so people only see their own friends
and the collections they're in.

**Spotify** (optional matching): create an app at
https://developer.spotify.com/dashboard with the redirect URI
`http://127.0.0.1:43821/callback` and the Web API checked. Put its Client ID
in `SPOTIFY_CLIENT_ID` in [`src/main/config.js`](src/main/config.js). New
Spotify apps are in development mode, so add each person's Spotify email
under **User Management**.

**Releases** (installer and auto-updates): releases are published to this
repo's GitHub Releases page, so the repo must be **public** (installed apps
download updates from there without a password). The release workflow uses
the built-in `GITHUB_TOKEN`, so there is no secret to set up.

### Releasing a new version

1. Change `"version"` in `package.json` (for example `1.0.0` to `1.0.1`).
2. Commit and push to `main`.

The **Release** workflow builds the installer on Windows and publishes it.
Every installed copy downloads the update in the background and installs it
on the next restart. The window shows a **Restart now** button when one is
ready.

## How it works

```
Window (src/renderer)  <-- preload.js bridge -->  Main process (src/main)
                                                    |-- importer + queue --> yt-dlp, ffmpeg --> library folder --> Spotify Local Files
                                                    |-- matcher + spotify --> Spotify Web API (adds real tracks to a playlist)
                                                    |-- sync + syncRunner --> Supabase (songs table + songs bucket)
                                                    '-- tray, updater, settings
```

| File | Job |
| --- | --- |
| `src/main/index.js` | Starts the app: window, tray, background sync, updates |
| `src/main/ipc.js` | Answers every request the window makes |
| `src/main/importer.js` | Downloads links with yt-dlp; converts files and zips |
| `src/main/splitter.js` | Splits one long video into songs (timestamps, chapters, or quiet gaps) |
| `src/main/timestamps.js` | Reads a track list like "3:15 Song name" |
| `src/main/friends.js` | Friends (Spotify auto-link and friend codes) and shared collections |
| `src/main/repair.js` | Converts songs to 44,100 Hz, the rate Spotify desktop plays reliably |
| `src/main/queue.js` | Imports one item at a time and reports progress |
| `src/main/matcher.js` | Decides whether a link is a song Spotify already has |
| `src/main/spotify.js` | Spotify sign-in, search, and adding to playlists |
| `src/main/library.js` | Lists songs, edits tags and covers, deletes songs |
| `src/main/sync.js` | Two-way sync between the folder and Supabase |
| `src/main/syncRunner.js` | When to sync: on start, after changes, every 10 minutes |
| `src/main/supabase.js` | Supabase connection that remembers your login |
| `src/main/tools.js` | Finds or downloads yt-dlp and ffmpeg |
| `src/main/updater.js` | Checks for, downloads, and installs new versions |
| `src/main/settings.js`, `src/main/tray.js`, `src/main/config.js` | Saved settings, the tray icon, and public constants |
| `src/preload.js` | The only functions the window is allowed to call |
| `src/renderer/` | The window: `index.html` layout, `styles.css` look, one script per tab |
| `supabase/schema.sql` | Database table, storage bucket, and security rules |
| `.github/workflows/` | Build check on pull requests, and the release workflow |

### How sync decides what to do

Each song has a row in the `songs` table with a fingerprint of the file, when
it last changed, and whether it was deleted. Each PC also remembers what the
cloud looked like after its last sync. Comparing the folder, the cloud, and
that memory shows what happened since: new or edited here means upload, new
or edited in the cloud means download, deleted on one side means delete on
the other. If a song was edited in both places, the newer edit wins. If the
folder is suddenly empty, everything is downloaded again instead of being
deleted everywhere.
