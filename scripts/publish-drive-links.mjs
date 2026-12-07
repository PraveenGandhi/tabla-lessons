#!/usr/bin/env node
/**
 * Publish fresh Google Drive file IDs to Firestore.
 *
 *   node scripts/publish-drive-links.mjs \
 *     --files=/tmp/remote.json \
 *     --links-out=drive-links.json \
 *     --apply
 *
 * Input is `rclone lsjson "gdrive:Tabla Lessons" --recursive`.
 * Patches only driveUrl, videos (when local videos exist), and updatedAt.
 * It never touches practicePages, pages, published, or other admin data.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, ...rest] = arg.slice(2).split('=');
      return [key, rest.join('=') || 'true'];
    }),
);

const filesPath = path.resolve(args.files ?? path.join(os.homedir(), 'Downloads/tabla-lessons-drive/drive-files.json'));
const libraryPath = path.resolve('public/data/library.json');
const configPath = path.resolve('public/config/firebase.json');
const linksOut = path.resolve(args['links-out'] ?? 'drive-links.json');
const stagingLinks = path.join(os.homedir(), 'Downloads/tabla-lessons-drive/drive-links.json');
const apply = args.apply === 'true';

if (!fs.existsSync(filesPath)) {
  console.error(`Missing rclone JSON: ${filesPath}`);
  process.exit(1);
}
if (!fs.existsSync(libraryPath)) {
  console.error(`Missing ${libraryPath}`);
  process.exit(1);
}

const files = JSON.parse(fs.readFileSync(filesPath, 'utf8')).filter((entry) => !entry.IsDir);
const library = JSON.parse(fs.readFileSync(libraryPath, 'utf8'));
const projectId = JSON.parse(fs.readFileSync(configPath, 'utf8')).projectId;
const lessonById = new Map(library.lessons.map((lesson) => [lesson.id, lesson]));

const byPath = new Map(files.map((entry) => [entry.Path, entry]));
const links = {};
const problems = [];

for (const lesson of library.lessons) {
  const id = lesson.id;
  const pdf = byPath.get(`${id}/${id}.pdf`);
  if (!pdf?.ID) {
    problems.push(`${id}: missing uploaded PDF`);
    continue;
  }
  const videoFiles = files
    .filter((entry) => entry.Path.startsWith(`${id}/`) && /\.(mp4|mov|m4v)$/i.test(entry.Path))
    .sort((a, b) => a.Path.localeCompare(b.Path));
  const titleByFile = new Map(
    (lesson.videos ?? []).map((video) => [path.basename(video.src), video.title]),
  );
  const videos = videoFiles.map((video, index) => {
    const name = path.basename(video.Path);
    return {
      title: titleByFile.get(name) ?? `Video ${index + 1}`,
      src: `https://drive.google.com/file/d/${video.ID}/view`,
      kind: 'drive',
    };
  });
  links[id] = {
    driveUrl: `https://drive.google.com/file/d/${pdf.ID}/view`,
    videos,
  };
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

fs.writeFileSync(linksOut, `${JSON.stringify(links, null, 2)}\n`);
fs.mkdirSync(path.dirname(stagingLinks), { recursive: true });
fs.copyFileSync(linksOut, stagingLinks);
console.log(`Mapped ${Object.keys(links).length} lessons; ${files.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.Path)).length} videos.`);

if (!apply) {
  console.log(`Dry run: wrote ${linksOut} and ${stagingLinks}, no Firestore writes.`);
  process.exit(0);
}

const cliConfigPath = path.join(os.homedir(), '.config/configstore/firebase-tools.json');
const cli = JSON.parse(fs.readFileSync(cliConfigPath, 'utf8'));
const clientId = process.env.FIREBASE_CLI_CLIENT_ID;
const clientSecret = process.env.FIREBASE_CLI_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error(
    'Set FIREBASE_CLI_CLIENT_ID and FIREBASE_CLI_CLIENT_SECRET, or use scripts/publish-drive-videos.mjs with a service account.',
  );
  process.exit(1);
}
let token = cli.tokens?.access_token;
let expiresAt = Number(cli.tokens?.expires_at ?? 0);

async function refresh() {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: cli.tokens?.refresh_token ?? '',
      grant_type: 'refresh_token',
    }),
  });
  const body = await response.json();
  if (!response.ok || !body.access_token) throw new Error(`Token refresh failed: ${response.status}`);
  token = body.access_token;
  expiresAt = Date.now() + Number(body.expires_in ?? 3600) * 1000;
}

if (!token || expiresAt < Date.now() + 60_000) await refresh();

const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
const headers = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

async function patchLesson(id, fields, masks) {
  const params = new URLSearchParams();
  for (const mask of masks) params.append('updateMask.fieldPaths', mask);
  const response = await fetch(`${base}/lessons/${encodeURIComponent(id)}?${params}`, {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify({ fields }),
  });
  if (response.status === 401) {
    await refresh();
    return patchLesson(id, fields, masks);
  }
  if (!response.ok) throw new Error(`${id}: ${response.status} ${(await response.text()).slice(0, 300)}`);
}

for (const lesson of library.lessons) {
  const link = links[lesson.id];
  const fields = {
    driveUrl: { stringValue: link.driveUrl },
    updatedAt: { timestampValue: new Date().toISOString() },
  };
  const masks = ['driveUrl', 'updatedAt'];
  if (link.videos.length) {
    fields.videos = {
      arrayValue: {
        values: link.videos.map((video) => ({
          mapValue: {
            fields: {
              title: { stringValue: video.title },
              src: { stringValue: video.src },
              kind: { stringValue: video.kind },
            },
          },
        })),
      },
    };
    masks.push('videos');
  }
  await patchLesson(lesson.id, fields, masks);
  console.log(`updated ${lesson.id}${link.videos.length ? ` (+${link.videos.length} videos)` : ''}`);
}

console.log('Firestore Drive links updated.');
