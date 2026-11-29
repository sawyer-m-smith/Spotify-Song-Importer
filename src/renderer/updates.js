/**
 * updates.js
 * Shows update progress: a banner with "Restart now" when a new version has
 * downloaded, and the update line and button in Settings > About.
 */

function renderUpdate(update) {
  if (!update) return;
  $('update-banner').hidden = update.state !== 'ready';
  $('update-text').textContent = `Version ${update.version} is ready.`;
  const lines = {
    dev: update.message,
    checking: 'Checking...',
    current: 'You have the latest version.',
    downloading: `Downloading version ${update.version || ''} ${update.message || ''}`.trim(),
    ready: `Version ${update.version} will install when you restart.`,
    error: `Could not check for updates: ${update.message}`,
  };
  $('update-line').textContent = lines[update.state] || '';
  $('check-update').disabled = update.state === 'dev' || update.state === 'checking' || update.state === 'downloading';
}

window.api.onUpdateStatus((update) => {
  App.state.update = update;
  renderUpdate(update);
});
App.onState.push((state) => renderUpdate(state.update));
$('check-update').addEventListener('click', () => window.api.checkForUpdate());
$('update-restart').addEventListener('click', () => window.api.installUpdate());
