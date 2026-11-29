/**
 * supabase.js
 * Creates the one Supabase client the whole app shares.
 *
 * Your login is saved to session.json in the app's data folder, so you stay
 * logged in between launches. (Node has no browser storage to keep it in.)
 */

const { createClient } = require('@supabase/supabase-js');
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { SUPABASE_URL, SUPABASE_KEY } = require('./config');

const sessionFile = path.join(app.getPath('userData'), 'session.json');

function readAll() {
  try {
    return JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  } catch {
    return {};
  }
}

function writeAll(data) {
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  fs.writeFileSync(sessionFile, JSON.stringify(data));
}

const fileStorage = {
  getItem: (key) => readAll()[key] ?? null,
  setItem: (key, value) => writeAll({ ...readAll(), [key]: value }),
  removeItem: (key) => {
    const data = readAll();
    delete data[key];
    writeAll(data);
  },
};

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    storage: fileStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});

/** Returns the logged-in user, or null. Never makes a network call. */
async function currentUser() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

module.exports = { supabase, currentUser };
