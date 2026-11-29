const linkBox = document.getElementById('link');
const importButton = document.getElementById('import');
const statusText = document.getElementById('status');

importButton.addEventListener('click', async () => {
  const url = linkBox.value.trim();
  if (!url) {
    statusText.textContent = 'Paste a link first.';
    return;
  }
  statusText.textContent = 'Downloading...';
  statusText.textContent = await window.api.importLink(url);
});

const emailBox = document.getElementById('email');
const passwordBox = document.getElementById('password');
const loginButton = document.getElementById('login');
const loginStatus = document.getElementById('login-status');

loginButton.addEventListener('click', async () => {
  loginStatus.textContent = 'Logging in...';
  loginStatus.textContent = await window.api.login(emailBox.value.trim(), passwordBox.value);
});

const syncButton = document.getElementById('sync');
const syncStatus = document.getElementById('sync-status');

syncButton.addEventListener('click', async () => {
  syncStatus.textContent = 'Syncing...';
  syncStatus.textContent = await window.api.sync();
});