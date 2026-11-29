/**
 * help.js
 * The Help tab: picture guides for playing your songs on this PC, your
 * phone, other PCs, and TVs. Any button with data-help="pc" (or phone,
 * other, tv) anywhere in the app jumps to that guide.
 */

App.showHelp = (page) => {
  App.showTab('help');
  document.querySelectorAll('.help-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.help === page)));
  document.querySelectorAll('.help-page').forEach((p) => (p.hidden = p.id !== 'help-' + page));
  window.scrollTo(0, 0);
};

document.querySelectorAll('[data-help]').forEach((b) => b.addEventListener('click', () => App.showHelp(b.dataset.help)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => App.showTab(b.dataset.goto)));

$('help-copy-path').addEventListener('click', async () => {
  await navigator.clipboard.writeText(App.state.settings.libraryDir);
  App.toast('Folder path copied');
});
