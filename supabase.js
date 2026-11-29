// Connects the app to Supabase.
// The login is saved to a small file in the app's data folder so you stay
// logged in between launches (Node has no browser storage to keep it in).
const { createClient } = require('@supabase/supabase-js');
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const SUPABASE_URL = 'https://lnkexwkymxlkcfjrgpeo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_IiQ_Q1qKCSAu1Fb2M5wUvg_KcjKSKyT';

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
  setItem: (key, value) => {
    const data = readAll();
    data[key] = value;
    writeAll(data);
  },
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

module.exports = supabase;
