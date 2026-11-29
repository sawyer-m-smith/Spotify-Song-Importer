/**
 * import.js
 * The Import tab: paste links, drop or choose files, and watch the queue.
 */

// ---- Links ----
$('import-links').addEventListener('click', async () => {
  const urls = $('links').value.split(/\s+/).filter(Boolean);
  if (!urls.length) return App.setStatus('links-status', 'Paste at least one link first.', 'error');
  const split = $('split-songs').checked;
  const timestamps = split ? $('split-timestamps').value : '';
  if (timestamps.trim() && urls.length > 1) {
    return App.setStatus('links-status', 'Pasted timestamps only work with one link at a time.', 'error');
  }
  const result = await window.api.importUrls(urls, { playlist: $('whole-playlist').checked, split, timestamps });
  if (!result.ok) return App.setStatus('links-status', result.error, 'error');
  $('links').value = '';
  $('split-timestamps').value = '';
  const what = split ? 'to split' : 'to the queue';
  App.setStatus('links-status', `Added ${result.count} link${result.count === 1 ? '' : 's'} ${what}.`, 'good');
});

// Splitting: show the optional timestamps box
$('split-songs').addEventListener('change', () => {
  $('split-options').hidden = !$('split-songs').checked;
});

// Ctrl+Enter in the box imports too
$('links').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) $('import-links').click();
});

// ---- Files ----
function filesResult(result) {
  if (!result.ok) return result.error && App.setStatus('files-status', result.error, 'error');
  const skipped = result.skipped ? ` (${result.skipped} skipped, not audio)` : '';
  App.setStatus('files-status', `Added ${result.count} file${result.count === 1 ? '' : 's'}${skipped}.`, 'good');
}

$('pick-files').addEventListener('click', async () => filesResult(await window.api.pickFiles()));

const drop = $('dropzone');
['dragenter', 'dragover'].forEach((type) =>
  drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.add('over');
  })
);
['dragleave', 'drop'].forEach((type) => drop.addEventListener(type, () => drop.classList.remove('over')));
drop.addEventListener('drop', async (event) => {
  event.preventDefault();
  const paths = [...event.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
  if (paths.length) filesResult(await window.api.importFiles(paths));
});
// Dropping anywhere else should not open the file in the window
['dragover', 'drop'].forEach((type) => document.addEventListener(type, (event) => event.preventDefault()));

// ---- Queue ----
function renderJobs(jobs) {
  $('jobs-empty').hidden = jobs.length > 0;
  $('jobs').replaceChildren(
    ...jobs
      .slice()
      .reverse()
      .map((job) => {
        const li = document.createElement('li');
        li.className = 'job';
        li.dataset.status = job.status;
        const icon = document.createElement('span');
        icon.className = 'icon';
        const label = document.createElement('span');
        label.className = 'label';
        label.textContent = job.label;
        label.title = job.label;
        const detail = document.createElement('span');
        detail.className = 'detail';
        detail.textContent =
          job.status === 'waiting' ? 'Waiting' : job.status === 'failed' ? job.error : job.status === 'done' ? job.detail || 'Added' : job.detail;
        if (job.status === 'done' && job.onSpotify?.length) li.classList.add('spotify');
        detail.title = detail.textContent;
        li.append(icon, label, detail);
        if (job.status === 'working') {
          const bar = document.createElement('div');
          bar.className = 'bar';
          const fill = document.createElement('div');
          fill.style.width = `${Math.max(2, job.percent || 0)}%`;
          bar.append(fill);
          li.append(bar);
        }
        return li;
      })
  );
}
window.api.onJobs(renderJobs);
App.onState.push((state) => renderJobs(state.jobs));
$('clear-finished').addEventListener('click', () => window.api.clearFinished());
