/**
 * config.js
 * Public settings that are the same for everyone who uses the app.
 *
 * Nothing in here is secret. The Supabase publishable key only lets people
 * talk to the project; the database and storage rules decide what they can do.
 * Never put the Supabase secret (service_role) key in this file.
 */

module.exports = {
  SUPABASE_URL: 'https://lnkexwkymxlkcfjrgpeo.supabase.co',
  SUPABASE_KEY: 'sb_publishable_IiQ_Q1qKCSAu1Fb2M5wUvg_KcjKSKyT',

  // Supabase names
  SONGS_BUCKET: 'songs',
  SONGS_TABLE: 'songs',

  // How often the app syncs on its own while running
  SYNC_EVERY_MINUTES: 10,

  // File types the app can import from your computer
  AUDIO_EXTENSIONS: ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus', '.wma', '.aiff', '.aif'],
};
