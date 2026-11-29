// Two-way sync between the Spotify Imports folder and the "songs" bucket.
//   - Songs on this PC but not in the cloud get uploaded.
//   - Songs in the cloud but not on this PC get downloaded.
// Each person's songs live in songs/<their user id>/, which the bucket's
// rules enforce. Cloud file names are the local name in base64url, because
// Supabase rejects emoji, accents and brackets that song titles often have.
const fs = require('fs');
const path = require('path');

const BUCKET = 'songs';

const toCloudName = (name) => Buffer.from(name, 'utf8').toString('base64url');

function fromCloudName(cloudName) {
  const name = Buffer.from(cloudName, 'base64url').toString('utf8');
  // Only accept plain mp3 file names, never anything that could be a path.
  if (!name.toLowerCase().endsWith('.mp3') || /[\\/]/.test(name) || name.startsWith('.')) return null;
  return name;
}

async function listCloud(supabase, userId) {
  const all = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .list(userId, { limit: pageSize, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw new Error('Could not read your cloud library: ' + error.message);
    all.push(...data.filter((f) => f.id)); // entries without an id are folders
    if (data.length < pageSize) break;
  }
  return all.map((f) => f.name);
}

async function syncLibrary({ supabase, folder, log }) {
  const { data } = await supabase.auth.getSession();
  const user = data.session?.user;
  if (!user) throw new Error('Log in to sync.');

  fs.mkdirSync(folder, { recursive: true });

  const cloudNames = new Set(await listCloud(supabase, user.id));
  const localNames = fs.readdirSync(folder).filter((n) => n.toLowerCase().endsWith('.mp3'));
  const localSet = new Set(localNames);

  let uploaded = 0;
  let downloaded = 0;
  let failed = 0;

  for (const name of localNames) {
    const cloudName = toCloudName(name);
    if (cloudNames.has(cloudName)) continue;
    log(`Uploading ${name}`);
    const fileData = fs.readFileSync(path.join(folder, name));
    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(`${user.id}/${cloudName}`, fileData, { contentType: 'audio/mpeg', upsert: false });
    if (error) {
      failed++;
      log(`Upload failed for ${name}: ${error.message}`);
    } else {
      uploaded++;
    }
  }

  for (const cloudName of cloudNames) {
    const name = fromCloudName(cloudName);
    if (!name || localSet.has(name)) continue;
    log(`Downloading ${name}`);
    const { data: blob, error } = await supabase.storage.from(BUCKET).download(`${user.id}/${cloudName}`);
    if (error) {
      failed++;
      log(`Download failed for ${name}: ${error.message}`);
      continue;
    }
    // Write to a temporary name first so Spotify never sees a half-written file.
    const dest = path.join(folder, name);
    const tmp = dest + '.part';
    fs.writeFileSync(tmp, Buffer.from(await blob.arrayBuffer()));
    fs.renameSync(tmp, dest);
    downloaded++;
  }

  return { uploaded, downloaded, failed, total: new Set([...localNames, ...[...cloudNames].map(fromCloudName).filter(Boolean)]).size };
}

module.exports = { syncLibrary, toCloudName, fromCloudName };
