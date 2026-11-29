/**
 * preload.js
 * The safe bridge between the window and the main process. The window can
 * only use the functions listed here, as window.api.something().
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const listen = (channel) => (callback) => ipcRenderer.on(channel, (event, payload) => callback(payload));

contextBridge.exposeInMainWorld('api', {
  getState: call('app:state'),

  login: call('auth:login'),
  signup: call('auth:signup'),
  logout: call('auth:logout'),
  skipAccount: call('auth:skip'),

  importUrls: call('import:urls'),
  importFiles: call('import:files'),
  pickFiles: call('import:pickFiles'),
  clearFinished: call('import:clear'),
  // Dropped files only reveal their location through this helper.
  pathForFile: (file) => webUtils.getPathForFile(file),

  listSongs: call('library:list'),
  getCover: call('library:cover'),
  updateSong: call('library:update'),
  deleteSong: call('library:delete'),
  pickCover: call('library:pickCover'),
  openLibrary: call('library:open'),
  revealSong: call('library:reveal'),

  syncNow: call('sync:now'),

  connectSpotify: call('spotify:connect'),
  disconnectSpotify: call('spotify:disconnect'),
  spotifyPlaylists: call('spotify:playlists'),

  friendsOverview: call('friends:overview'),
  setFriendName: call('friends:setName'),
  addFriendByCode: call('friends:addByCode'),
  removeFriend: call('friends:remove'),
  createCollection: call('collections:create'),
  addCollectionMember: call('collections:addMember'),
  leaveCollection: call('collections:leave'),
  shareSongs: call('collections:share'),
  unshareSong: call('collections:unshare'),
  openSharedFolder: call('collections:openFolder'),

  checkForUpdate: call('update:check'),
  installUpdate: call('update:install'),

  setSettings: call('settings:set'),
  chooseFolder: call('settings:chooseFolder'),
  openExternal: call('shell:openExternal'),

  onLog: listen('log'),
  onJobs: listen('jobs'),
  onSyncStatus: listen('sync-status'),
  onLibraryChanged: listen('library-changed'),
  onUpdateStatus: listen('update-status'),
  onFriendsChanged: listen('friends-changed'),
});
