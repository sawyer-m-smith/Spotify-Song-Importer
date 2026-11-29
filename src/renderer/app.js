/**
 * app.js
 * Shared pieces of the window: tabs, the sync button in the header, the
 * account screen, pop-up messages (toasts), and the activity log.
 * Other files (import.js, library.js, settings.js) build on the App object.
 */

const $ = (id) => document.getElementById(id);

const App = {
  state: null, // { email, settings, version, sync, jobs, ... } from the main process
  onTab: {}, // tab name -> function called when that tab opens
  onState: [], // functions called whenever state is reloaded
};

/** Shows a short message at the bottom of the window. */
App.toast = (text) => {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(App.toast.timer);
  App.toast.timer = setTimeout(() => (t.hidden = true), 3000);
};

App.setStatus = (id, text, kind = '') => {
  $(id).textContent = text || '';
  $(id).className = 'status' + (kind ? ' ' + kind : '');
};

App.timeAgo = (ms) => {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

App.reloadState = async () => {
  App.state = await window.api.getState();
  App.onState.forEach((fn) => fn(App.state));
  return App.state;
};

// ---- Tabs ----
App.showTab = (name) => {
  document.querySelectorAll('.tab-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  document.querySelectorAll('.tab-panel').forEach((p) => (p.hidden = p.id !== 'tab-' + name));
  if (App.onTab[name]) App.onTab[name]();
};
document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => App.showTab(b.dataset.tab)));

// ---- Sync button in the header ----
function showSync(sync) {
  const pill = $('sync-pill');
  const signedIn = !!App.state?.email;
  pill.dataset.state = signedIn ? sync.state : 'off';
  let text = 'Not signed in';
  if (signedIn) {
    if (sync.state === 'syncing') text = 'Syncing...';
    else if (sync.state === 'error') text = 'Sync problem';
    else if (sync.state === 'done') text = `Synced ${App.timeAgo(sync.at)}`;
    else text = 'Sync now';
  }
  $('sync-text').textContent = text;
  pill.title = sync.state === 'error' && sync.message ? sync.message : signedIn ? 'Sync now' : 'Sign in to sync';
}
window.api.onSyncStatus((sync) => {
  App.state.sync = sync;
  showSync(sync);
});
setInterval(() => App.state && showSync(App.state.sync), 30000);
$('sync-pill').addEventListener('click', () => {
  if (App.state.email) window.api.syncNow();
  else showGate(true);
});

// ---- Account screen ----
let signupMode = false;
function setMode(signup) {
  signupMode = signup;
  $('mode-login').setAttribute('aria-selected', String(!signup));
  $('mode-signup').setAttribute('aria-selected', String(signup));
  $('account-submit').textContent = signup ? 'Create account' : 'Log in';
  $('password').autocomplete = signup ? 'new-password' : 'current-password';
  App.setStatus('account-status', '');
}
$('mode-login').addEventListener('click', () => setMode(false));
$('mode-signup').addEventListener('click', () => setMode(true));

function showGate(show) {
  $('gate').hidden = !show;
  if (show) $('email').focus();
}
App.showGate = showGate;

$('account-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = $('email').value.trim();
  const password = $('password').value;
  $('account-submit').disabled = true;
  App.setStatus('account-status', signupMode ? 'Creating your account...' : 'Logging in...');
  const result = signupMode ? await window.api.signup(email, password) : await window.api.login(email, password);
  $('account-submit').disabled = false;
  if (!result.ok) return App.setStatus('account-status', result.error, 'error');
  if (result.needsConfirm) {
    setMode(false);
    return App.setStatus('account-status', 'Check your email and click the confirmation link, then log in here.', 'good');
  }
  $('password').value = '';
  showGate(false);
  await App.reloadState();
  App.toast(`Signed in as ${result.email}`);
});

$('skip-account').addEventListener('click', async () => {
  await window.api.skipAccount();
  showGate(false);
  await App.reloadState();
});

// ---- Activity log ----
App.log = (message) => {
  const line = document.createElement('div');
  line.textContent = message;
  $('log').appendChild(line);
  while ($('log').childElementCount > 500) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
};
window.api.onLog(App.log);

// ---- Start ----
App.onState.push((state) => showSync(state.sync));
window.addEventListener('DOMContentLoaded', async () => {
  const state = await App.reloadState();
  if (!state.email && !state.settings.skipAccount) showGate(true);
  App.showTab('import');
});
