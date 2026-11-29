// Runs inside the window. Handles clicks and shows what main.js reports back.
const $ = (id) => document.getElementById(id);

// ---- Activity log ----
function addLog(message) {
  const line = document.createElement('div');
  line.textContent = message;
  $('log').appendChild(line);
  while ($('log').childElementCount > 300) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
}
window.api.onLog(addLog);

function setStatus(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = 'status' + (kind ? ' ' + kind : '');
}

// ---- Account ----
function showAccount(email) {
  $('account').hidden = !email;
  $('login-card').hidden = !!email;
  $('account-email').textContent = email || '';
  $('sync').disabled = !email;
  if (!email) setStatus('sync-status', 'Log in to back up and sync your songs.');
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); // stop the form from reloading the page
  $('login').disabled = true;
  setStatus('login-status', 'Logging in...');
  const result = await window.api.login($('email').value.trim(), $('password').value);
  $('login').disabled = false;
  if (result.ok) {
    $('password').value = '';
    setStatus('login-status', '');
    showAccount(result.email);
  } else {
    setStatus('login-status', 'Login failed: ' + result.error, 'error');
  }
});

$('logout').addEventListener('click', async () => {
  await window.api.logout();
  showAccount(null);
});

// ---- Import ----
window.api.onImportProgress((pct) => {
  $('progress-bar').style.width = pct + '%';
});

$('import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const url = $('link').value.trim();
  if (!url) return;
  $('import').disabled = true;
  $('progress-bar').style.width = '0%';
  setStatus('status', 'Downloading...');
  const result = await window.api.importLink(url);
  $('import').disabled = false;
  if (result.ok) {
    $('link').value = '';
    $('progress-bar').style.width = '100%';
    setStatus('status', 'Added ' + (result.name || 'your song') + ' to your library.', 'good');
  } else {
    $('progress-bar').style.width = '0%';
    setStatus('status', result.error, 'error');
  }
});

// ---- Library and sync ----
function timeAgo(ms) {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes === 1) return '1 minute ago';
  if (minutes < 60) return minutes + ' minutes ago';
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

let lastSync = null;
function showLastSync() {
  if (!lastSync) return;
  const parts = [`Synced ${timeAgo(lastSync.at)}`, `${lastSync.total} song${lastSync.total === 1 ? '' : 's'}`];
  if (lastSync.uploaded) parts.push(`${lastSync.uploaded} uploaded`);
  if (lastSync.downloaded) parts.push(`${lastSync.downloaded} downloaded`);
  if (lastSync.failed) parts.push(`${lastSync.failed} failed (see Activity)`);
  setStatus('sync-status', parts.join(' · '), lastSync.failed ? 'error' : '');
}
setInterval(showLastSync, 30000);

window.api.onSyncStatus((s) => {
  if (s.state === 'syncing') {
    $('sync').disabled = true;
    setStatus('sync-status', 'Syncing...');
  } else if (s.state === 'done') {
    $('sync').disabled = false;
    lastSync = s;
    showLastSync();
  } else if (s.state === 'error') {
    $('sync').disabled = false;
    setStatus('sync-status', s.message, 'error');
  }
});

$('sync').addEventListener('click', () => window.api.sync());
$('open-folder').addEventListener('click', () => window.api.openLibrary());

// ---- First-run Spotify tip ----
function tipSeen() {
  try { return localStorage.getItem('spotifyTipDone') === 'yes'; } catch { return false; }
}
$('tip-close').addEventListener('click', () => {
  try { localStorage.setItem('spotifyTipDone', 'yes'); } catch {}
  $('spotify-tip').hidden = true;
});
$('copy-folder').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('folder').textContent);
  $('copy-folder').textContent = 'Copied!';
  setTimeout(() => ($('copy-folder').textContent = 'Copy its path'), 1500);
});

// ---- Start up ----
window.api.getState().then((state) => {
  $('folder').textContent = state.folder;
  $('spotify-tip').hidden = tipSeen();
  showAccount(state.email);
});
