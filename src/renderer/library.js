/**
 * library.js
 * The Library tab: every song as a card with its cover, search and sort,
 * and the editor for changing a song's title, artist, album, or cover, or
 * deleting it. Changes are saved into the file and sync to your other PCs.
 */

let songs = [];
const covers = new Map(); // file name -> data URL (or '' when the song has none)

// Loads covers only for cards that scroll into view, to keep big libraries fast.
const coverObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      coverObserver.unobserve(entry.target);
      loadCover(entry.target.dataset.name, entry.target.querySelector('img'));
    }
  },
  { rootMargin: '200px' }
);

async function loadCover(name, img) {
  if (!covers.has(name)) {
    try {
      covers.set(name, (await window.api.getCover(name)) || '');
    } catch {
      covers.set(name, '');
    }
  }
  const url = covers.get(name);
  if (url) img.src = url;
  else img.removeAttribute('src');
}

function coverBox(name) {
  const box = document.createElement('div');
  box.className = 'cover';
  const img = document.createElement('img');
  img.alt = '';
  const note = document.createElement('span');
  note.className = 'note';
  note.textContent = '♪';
  img.addEventListener('load', () => (note.hidden = true));
  box.append(img, note);
  return box;
}

function render() {
  const query = $('search').value.trim().toLowerCase();
  const sort = $('sort').value;
  const shown = songs
    .filter((s) => !query || `${s.title} ${s.artist} ${s.album}`.toLowerCase().includes(query))
    .sort((a, b) =>
      sort === 'title' ? a.title.localeCompare(b.title) : sort === 'artist' ? (a.artist || '~').localeCompare(b.artist || '~') || a.title.localeCompare(b.title) : b.addedAt - a.addedAt
    );

  $('song-count').textContent = songs.length ? songs.length : '';
  $('songs-empty').hidden = shown.length > 0;
  $('songs-empty').textContent = songs.length ? 'No songs match your search.' : 'No songs yet. Import some from the Import tab.';

  $('songs').replaceChildren(
    ...shown.map((song) => {
      const li = document.createElement('li');
      li.className = 'song';
      li.tabIndex = 0;
      li.dataset.name = song.name;
      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = song.title;
      title.title = song.title;
      const artist = document.createElement('div');
      artist.className = 'artist';
      artist.textContent = song.artist || 'Unknown artist';
      li.append(coverBox(song.name), title, artist);
      li.addEventListener('click', () => openEditor(song));
      li.addEventListener('keydown', (e) => e.key === 'Enter' && openEditor(song));
      coverObserver.observe(li);
      return li;
    })
  );
}

async function refresh() {
  songs = await window.api.listSongs();
  render();
}
App.refreshLibrary = refresh;

$('search').addEventListener('input', render);
$('sort').addEventListener('change', render);
$('open-folder').addEventListener('click', () => window.api.openLibrary());
window.api.onLibraryChanged(() => refresh());
App.onTab.library = refresh;

// ---- Spotify setup tip ----
App.onState.push((state) => ($('spotify-tip').hidden = !!state.settings.spotifyTipDone));
$('tip-done').addEventListener('click', async () => {
  await window.api.setSettings({ spotifyTipDone: true });
  $('spotify-tip').hidden = true;
});
$('copy-path').addEventListener('click', async () => {
  await navigator.clipboard.writeText(App.state.settings.libraryDir);
  App.toast('Folder path copied');
});

// ---- Editor ----
let editing = null; // { song, coverPath }

function openEditor(song) {
  editing = { song, coverPath: null };
  $('ed-title').value = song.title;
  $('ed-artist').value = song.artist;
  $('ed-album').value = song.album;
  $('ed-file').textContent = song.name;
  $('ed-cover-note').textContent = '';
  App.setStatus('ed-status', '');
  disarmDelete();
  const img = $('ed-cover');
  img.removeAttribute('src');
  loadCover(song.name, img);
  $('editor').hidden = false;
  $('ed-title').focus();
}

function closeEditor() {
  $('editor').hidden = true;
  editing = null;
}

$('ed-cancel').addEventListener('click', closeEditor);
$('editor').addEventListener('click', (e) => e.target.id === 'editor' && closeEditor());
document.addEventListener('keydown', (e) => e.key === 'Escape' && !$('editor').hidden && closeEditor());

$('ed-change-cover').addEventListener('click', async () => {
  const file = await window.api.pickCover();
  if (!file) return;
  editing.coverPath = file;
  $('ed-cover-note').textContent = 'New cover will be cropped square when you save.';
});

$('ed-reveal').addEventListener('click', () => window.api.revealSong(editing.song.name));

$('editor-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('ed-save').disabled = true;
  App.setStatus('ed-status', 'Saving...');
  const { song, coverPath } = editing;
  const result = await window.api.updateSong(song.name, {
    title: $('ed-title').value,
    artist: $('ed-artist').value,
    album: $('ed-album').value,
    coverPath,
  });
  $('ed-save').disabled = false;
  if (!result.ok) return App.setStatus('ed-status', result.error, 'error');
  covers.delete(song.name);
  covers.delete(result.name);
  closeEditor();
  App.toast('Saved. It will sync to your other PCs.');
  refresh();
});

// Deleting takes two clicks so it can't happen by accident.
function disarmDelete() {
  $('ed-delete').classList.remove('armed');
  $('ed-delete').textContent = 'Delete song';
}
$('ed-delete').addEventListener('click', async () => {
  const button = $('ed-delete');
  if (!button.classList.contains('armed')) {
    button.classList.add('armed');
    button.textContent = App.state.email ? 'Click again to delete from all PCs' : 'Click again to delete';
    return;
  }
  const result = await window.api.deleteSong(editing.song.name);
  if (!result.ok) return App.setStatus('ed-status', result.error, 'error');
  closeEditor();
  App.toast('Song deleted');
  refresh();
});

// Keep the count in the tab up to date from the start.
window.addEventListener('DOMContentLoaded', refresh);
