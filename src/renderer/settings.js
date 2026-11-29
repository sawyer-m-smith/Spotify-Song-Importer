/**
 * settings.js
 * The Settings tab: account, library folder, background behavior, the
 * activity log, and the app version.
 */

function renderSettings(state) {
  const s = state.settings;
  $('account-line').textContent = state.email ? `Signed in as ${state.email}. Your library syncs to every PC you sign in on.` : 'Not signed in. Your songs stay on this PC only.';
  $('account-action').textContent = state.email ? 'Log out' : 'Sign in or create account';
  $('folder-path').textContent = s.libraryDir;
  $('close-to-tray').checked = s.closeToTray;
  $('start-with-windows').checked = s.startWithWindows;
  $('start-with-windows').disabled = !state.canStartWithWindows;
  $('start-note').hidden = state.canStartWithWindows;
  $('version').textContent = `Song Importer ${state.version}`;
}
App.onState.push(renderSettings);

$('account-action').addEventListener('click', async () => {
  if (App.state.email) {
    await window.api.logout();
    await App.reloadState();
    App.toast('Logged out');
  } else {
    App.showGate(true);
  }
});

$('change-folder').addEventListener('click', async () => {
  const settings = await window.api.chooseFolder();
  App.state.settings = settings;
  renderSettings(App.state);
  App.refreshLibrary();
});
$('open-folder-2').addEventListener('click', () => window.api.openLibrary());

$('close-to-tray').addEventListener('change', (e) => window.api.setSettings({ closeToTray: e.target.checked }));
$('start-with-windows').addEventListener('change', (e) => window.api.setSettings({ startWithWindows: e.target.checked }));
