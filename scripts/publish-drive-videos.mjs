import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const root = path.join(os.homedir(), 'Downloads', 'tabla-lessons-drive');
const upload = path.join(root, 'upload');
const remoteFile = process.argv[2] ?? path.join(root, 'drive-files.json');
const linksFile =
  process.argv.slice(3).find((arg) => !arg.startsWith('--')) ??
  path.resolve('drive-links.json');
const apply = process.argv.includes('--apply');

if (!fs.existsSync(remoteFile)) throw new Error(`Missing remote listing: ${remoteFile}`);
const remote = JSON.parse(fs.readFileSync(remoteFile, 'utf8')).filter((entry) => !entry.IsDir);
const byPath = new Map(remote.map((entry) => [entry.Path, entry]));

const links = fs.existsSync(linksFile) ? JSON.parse(fs.readFileSync(linksFile, 'utf8')) : {};
const ids = fs.readdirSync(upload)
  .filter((id) => /^\d{4}$/.test(id))
  .filter((id) => Number(id) >= 6 && Number(id) <= 24)
  .sort();

const updates = [];
for (const id of ids) {
  const localVideos = fs.readdirSync(path.join(upload, id))
    .filter((name) => /\.(mp4|mov|m4v)$/i.test(name))
    .sort();
  if (!localVideos.length) continue;
  const videos = localVideos.map((name, index) => {
    const entry = byPath.get(`${id}/${name}`);
    if (!entry?.ID) throw new Error(`Missing uploaded video: ${id}/${name}`);
    return {
      title: `Video ${index + 1}`,
      src: `https://drive.google.com/file/d/${entry.ID}/view`,
      kind: 'drive',
    };
  });
  updates.push({ id, videos });
  links[id] = { ...(links[id] ?? {}), videos };
}

for (const update of updates) {
  console.log(`${update.id}: ${update.videos.length} video(s)`);
}
fs.mkdirSync(path.dirname(linksFile), { recursive: true });
if (apply) {
  fs.writeFileSync(linksFile, `${JSON.stringify(links, null, 2)}\n`);
  fs.copyFileSync(linksFile, path.join(root, 'drive-links.json'));
  console.log(`Wrote ${linksFile} and ${path.join(root, 'drive-links.json')}`);
}
if (!apply) {
  console.log('Dry run; pass --apply to write local links and Firestore.');
  process.exit(0);
}

process.env.GOOGLE_APPLICATION_CREDENTIALS ??= path.join(os.homedir(), '.config/tabla-lessons/service-account.json');
const app = initializeApp({ credential: applicationDefault(), projectId: 'tabla-lessons' });
const db = getFirestore(app);
for (const update of updates) {
  await db.collection('lessons').doc(update.id).set(
    { videos: update.videos, updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
  console.log(`Firestore ${update.id}: ${update.videos.length} video(s)`);
}
console.log('Done.');
