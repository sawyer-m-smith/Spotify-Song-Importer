/**
 * spotify.js (window side)
 * The Spotify card in Settings and the "Use Spotify's version" switch on the
 * Import tab: connecting your account, choosing where matched songs go, and
 * turning matching on or off.
 */

let playlistsLoaded = false;

function renderSpotify(state) {
  const sp = state.spotify;
  const s = state.settings;
  $('spotify-connect').textContent = sp.connected ? 'Disconnect Spotify' : 'Connect Spotify';
  $('spotify-connect').disabled = !sp.configured;
  $('spotify-line').textContent = !sp.configured
    ? 'Not set up yet: the app needs a Spotify Client ID (see the README).'
    : sp.connected
      ? `Connected as ${sp.user?.name || 'your Spotify account'}.`
      : 'Not connected.';
  $('spotify-options').hidden = !sp.connected;

  for (const id of ['use-spotify', 'use-spotify-2']) {
    $(id).checked = sp.connected && s.useSpotifyVersion;
    $(id).disabled = !sp.connected;
  }
  $('spotify-hint').textContent = sp.connected ? `(adds to ${s.spotifyTarget.name})` : '(connect Spotify in Settings)';

  if (sp.connected && !playlistsLoaded) loadPlaylists(s.spotifyTarget);
}
App.onState.push(renderSpotify);

async function loadPlaylists(current) {
  const select = $('spotify-target');
  const result = await window.api.spotifyPlaylists();
  if (!result.ok) return App.setStatus('spotify-status', result.error, 'error');
  playlistsLoaded = true;
  const options = [{ id: 'liked', name: 'Liked Songs' }, ...result.playlists];
  select.replaceChildren(
    ...options.map((p) => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      return o;
    })
  );
  select.value = options.some((p) => p.id === current.id) ? current.id : 'liked';
}

$('spotify-connect').addEventListener('click', async () => {
  if (App.state.spotify.connected) {
    await window.api.disconnectSpotify();
    playlistsLoaded = false;
    App.setStatus('spotify-status', '');
    return App.reloadState();
  }
  App.setStatus('spotify-status', 'Finish signing in on the Spotify page that just opened in your browser...');
  $('spotify-connect').disabled = true;
  const result = await window.api.connectSpotify();
  $('spotify-connect').disabled = false;
  if (!result.ok) return App.setStatus('spotify-status', result.error, 'error');
  App.setStatus('spotify-status', 'Connected! Turn on "Use Spotify\'s version" to start matching.', 'good');
  App.reloadState();
});

$('spotify-target').addEventListener('change', async (e) => {
  const option = e.target.selectedOptions[0];
  await window.api.setSettings({ spotifyTarget: { id: option.value, name: option.textContent } });
  App.reloadState();
});

for (const id of ['use-spotify', 'use-spotify-2']) {
  $(id).addEventListener('change', async (e) => {
    await window.api.setSettings({ useSpotifyVersion: e.target.checked });
    App.reloadState();
  });
}
