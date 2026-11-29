/**
 * tray.js
 * The small icon by the clock (the "system tray"). It keeps the app running
 * after you close the window, so syncing carries on in the background.
 */

const { Tray, Menu, nativeImage, app } = require('electron');
const path = require('path');

let tray = null;

/**
 * actions: { show, syncNow, quit, isStartWithWindows, setStartWithWindows, canStartWithWindows }
 */
function createTray(actions) {
  // The same picture as the app icon. Windows gets an .ico, which holds every
  // size it might need (16 px at normal scaling up to 32 px on 200% screens),
  // so the tray icon stays sharp and matches the taskbar.
  const file = process.platform === 'win32' ? 'icon.ico' : 'tray.png';
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', file));
  tray = new Tray(icon);
  tray.setToolTip('Song Importer');
  tray.on('click', actions.show);

  const rebuild = () => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Song Importer', click: actions.show },
        { label: 'Sync now', click: actions.syncNow },
        { type: 'separator' },
        {
          label: 'Start with Windows',
          type: 'checkbox',
          enabled: actions.canStartWithWindows(),
          checked: actions.isStartWithWindows(),
          click: (item) => {
            actions.setStartWithWindows(item.checked);
            rebuild();
          },
        },
        { type: 'separator' },
        { label: 'Quit', click: actions.quit },
      ])
    );
  };
  rebuild();
  return { rebuild, setToolTip: (text) => tray && tray.setToolTip(text) };
}

module.exports = { createTray };
