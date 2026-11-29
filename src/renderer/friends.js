/**
 * friends.js (window side)
 * The Friends tab: your name and friend code, adding friends, your friends
 * list, and shared collections. Also the "Share with a collection" row in
 * the song editor (library.js opens the editor; this fills in the choices).
 */

App.friends = null; // the last overview from the main process

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

async function loadFriends() {
  const data = await window.api.friendsOverview();
  App.friends = data;
  renderFriends(data);
  return data;
}

function renderFriends(data) {
  $('fr-signed-out').hidden = data.signedIn;
  $('fr-setup').hidden = !data.error;
  $('fr-main').hidden = !data.signedIn || !!data.error;
  if (data.error) $('fr-setup-text').textContent = data.error;

  const waitingOnYou = (data.friends || []).filter((f) => f.waitingOn === 'you').length;
  $('friend-badge').textContent = waitingOnYou ? String(waitingOnYou) : '';
  if (!data.signedIn || data.error) return;

  // You
  if (document.activeElement !== $('fr-name')) $('fr-name').value = data.profile.name;
  $('fr-code').textContent = data.profile.code;
  $('fr-shared-path').textContent = data.sharedDir;

  // Spotify auto-linking
  const line = $('fr-spotify-line');
  const btn = $('fr-spotify-btn');
  btn.hidden = data.spotify === 'ok';
  if (data.spotify === 'ok') {
    line.textContent = 'Friends you follow on Spotify are added automatically once they follow you back (and use this app).';
  } else if (data.spotify === 'needs-reconnect') {
    line.textContent = 'Reconnect Spotify once so the app can check who you follow. Then friends link automatically.';
    btn.textContent = 'Reconnect Spotify';
  } else {
    line.textContent = 'Connect Spotify to find friends automatically: if you follow each other, you get linked.';
    btn.textContent = 'Connect Spotify';
  }

  // Friends list
  const friends = data.friends || [];
  $('fr-empty').hidden = friends.length > 0;
  $('fr-list').replaceChildren(...friends.map(friendRow));

  // New collection: one chip per accepted friend
  const accepted = friends.filter((f) => f.status === 'accepted');
  $('fr-new-friends').replaceChildren(
    ...(accepted.length
      ? accepted.map((f) => {
          const label = el('label', 'chip');
          const box = el('input');
          box.type = 'checkbox';
          box.value = f.id;
          label.append(box, document.createTextNode(' ' + f.name));
          return label;
        })
      : [el('span', 'muted small', 'Add a friend first, or make one just for your own PCs.')])
  );

  // Collections
  $('fr-collections').replaceChildren(...(data.collections || []).map((c) => collectionCard(c, accepted)));
  fillShareSelect();
}

function friendRow(f) {
  const li = el('li', 'person');
  const avatar = el('span', 'avatar', (f.name[0] || '?').toUpperCase());
  const text = el('div', 'grow');
  text.append(el('div', 'name', f.name));
  let detail = f.source === 'spotify' ? 'Linked through Spotify' : 'Added by friend code';
  if (f.waitingOn === 'them') detail = 'You follow them on Spotify. Waiting for them to follow you back.';
  if (f.waitingOn === 'you') detail = 'Follows you on Spotify. Follow them back to link up.';
  text.append(el('div', 'muted small', detail));
  const remove = el('button', 'link danger-link', f.status === 'accepted' ? 'Remove' : 'Dismiss');
  remove.addEventListener('click', async () => {
    if (!remove.dataset.armed) {
      remove.dataset.armed = '1';
      remove.textContent = 'Click again to confirm';
      return;
    }
    const result = await window.api.removeFriend(f.id);
    if (!result.ok) return App.toast(result.error);
    loadFriends();
  });
  li.append(avatar, text, remove);
  if (f.status !== 'accepted') li.classList.add('pending');
  return li;
}

function collectionCard(c, accepted) {
  const card = el('div', 'collection');
  const head = el('div', 'card-head');
  const title = el('div');
  title.append(el('h3', '', c.name), el('div', 'muted small', c.members.map((m) => m.name).join(', ')));
  const leave = el('button', 'link danger-link', 'Leave');
  leave.addEventListener('click', async () => {
    if (!leave.dataset.armed) {
      leave.dataset.armed = '1';
      leave.textContent = 'Click again to leave';
      return;
    }
    const result = await window.api.leaveCollection(c.id);
    if (!result.ok) return App.toast(result.error);
    loadFriends();
  });
  head.append(title, leave);
  card.append(head);

  // Add a friend who isn't in it yet
  const notIn = accepted.filter((f) => !c.members.some((m) => m.id === f.id));
  if (notIn.length) {
    const row = el('div', 'row');
    const select = el('select');
    select.append(...notIn.map((f) => Object.assign(el('option', '', f.name), { value: f.id })));
    const add = el('button', 'small-btn', 'Add to collection');
    add.addEventListener('click', async () => {
      const result = await window.api.addCollectionMember(c.id, select.value);
      if (!result.ok) return App.toast(result.error);
      loadFriends();
    });
    row.append(select, add);
    card.append(row);
  }

  const list = el('ul', 'shared-songs');
  if (!c.songs.length) list.append(el('li', 'muted small', 'No songs yet.'));
  for (const s of c.songs) {
    const li = el('li');
    li.append(el('span', 'grow', s.name.replace(/\.mp3$/i, '')));
    const x = el('button', 'link danger-link', 'Remove');
    x.title = 'Removes it from the collection for everyone';
    x.addEventListener('click', async () => {
      const result = await window.api.unshareSong(c.id, s.name);
      if (!result.ok) return App.toast(result.error);
      loadFriends();
    });
    li.append(x);
    list.append(li);
  }
  card.append(list);
  return card;
}

// ---- Song editor: share with a collection ----

function fillShareSelect() {
  const collections = App.friends?.collections || [];
  $('ed-share').hidden = !collections.length;
  $('ed-share-target').replaceChildren(...collections.map((c) => Object.assign(el('option', '', c.name), { value: c.id })));
}

$('ed-share-btn').addEventListener('click', async () => {
  const name = $('ed-file').textContent;
  const cid = $('ed-share-target').value;
  if (!name || !cid) return;
  $('ed-share-btn').disabled = true;
  App.setStatus('ed-status', 'Sharing...');
  const result = await window.api.shareSongs(cid, [name]);
  $('ed-share-btn').disabled = false;
  if (!result.ok) return App.setStatus('ed-status', result.error, 'error');
  App.setStatus('ed-status', `Shared with ${$('ed-share-target').selectedOptions[0].textContent}.`, 'good');
  loadFriends();
});

// ---- Buttons ----

$('fr-name-save').addEventListener('click', async () => {
  const result = await window.api.setFriendName($('fr-name').value);
  App.setStatus('fr-me-status', result.ok ? 'Saved.' : result.error, result.ok ? 'good' : 'error');
});

$('fr-code-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('fr-code').textContent);
  App.toast('Friend code copied');
});

$('fr-add').addEventListener('click', async () => {
  const result = await window.api.addFriendByCode($('fr-add-code').value);
  if (!result.ok) return App.setStatus('fr-add-status', result.error, 'error');
  $('fr-add-code').value = '';
  App.setStatus('fr-add-status', `You and ${result.result?.display_name || 'your friend'} are now friends.`, 'good');
  loadFriends();
});
$('fr-add-code').addEventListener('keydown', (e) => e.key === 'Enter' && $('fr-add').click());

$('fr-spotify-btn').addEventListener('click', async () => {
  if (App.friends?.spotify === 'needs-reconnect') await window.api.disconnectSpotify();
  App.setStatus('fr-add-status', 'Finish signing in on the Spotify page that just opened in your browser...');
  const result = await window.api.connectSpotify();
  if (!result.ok) return App.setStatus('fr-add-status', result.error, 'error');
  App.setStatus('fr-add-status', 'Spotify connected. Looking for friends...', 'good');
  await App.reloadState();
  setTimeout(loadFriends, 2500);
});

$('fr-new').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ids = [...$('fr-new-friends').querySelectorAll('input:checked')].map((b) => b.value);
  const result = await window.api.createCollection($('fr-new-name').value, ids);
  if (!result.ok) return App.setStatus('fr-new-status', result.error, 'error');
  $('fr-new-name').value = '';
  App.setStatus('fr-new-status', 'Collection created. Share songs to it from the Library tab.', 'good');
  loadFriends();
});

$('fr-open-shared').addEventListener('click', () => window.api.openSharedFolder());

App.onTab.friends = loadFriends;
window.api.onFriendsChanged(() => loadFriends());
// Load once at start so the badge and the editor's share list are ready.
App.onState.push((state) => {
  if (state.email && !App.friends) loadFriends();
});
