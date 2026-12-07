#!/usr/bin/env node
/**
 * Seed Firestore metadata/search text and Drive links from the static library.
 *
 * PDFs are NOT uploaded. They stay in Google Drive and are shared manually.
 *
 * Optional mapping file (recommended for the initial 31 lessons):
 *   drive-links.json
 *   { "0027": "https://drive.google.com/file/d/FILE_ID/view", ... }
 *
 * Local emulators:
 *   FIRESTORE_EMULATOR_HOST=localhost:8080 \
 *   FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 \
 *   node scripts/seed-firestore.mjs --project=demo-tabla-lessons --admin=you@example.com
 *
 * Production:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/service-account.json \
 *   node scripts/seed-firestore.mjs --project=your-project --admin=you@example.com
 */
import fs from 'node:fs';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, ...rest] = arg.slice(2).split('=');
      return [key, rest.join('=') || 'true'];
    }),
);

const configPath = 'public/config/firebase.json';
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
const projectId = args.project || config.projectId;
if (!projectId) {
  console.error('Missing project id: pass --project=... or create public/config/firebase.json.');
  process.exit(1);
}

const usingEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
if (!usingEmulator && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error('Set GOOGLE_APPLICATION_CREDENTIALS for production, or FIRESTORE_EMULATOR_HOST for the emulator.');
  process.exit(1);
}

const appOptions = { projectId };
if (!usingEmulator) appOptions.credential = applicationDefault();
initializeApp(appOptions);
const db = getFirestore();

if (!fs.existsSync('public/data/library.json')) {
  console.error('Missing public/data/library.json. Run npm run index first.');
  process.exit(1);
}

const library = JSON.parse(fs.readFileSync('public/data/library.json', 'utf8'));
const driveLinks = fs.existsSync('drive-links.json')
  ? JSON.parse(fs.readFileSync('drive-links.json', 'utf8'))
  : {};

let missingLinks = 0;

for (const lesson of library.lessons) {
  const ref = db.collection('lessons').doc(lesson.id);
  const existing = await ref.get();
  const current = existing.exists ? existing.data() : {};

  // Never clear a Drive link or videos added in the admin UI by re-running the seed.
  const localDrive = String(driveLinks[lesson.id] ?? lesson.driveUrl ?? '').trim();
  const driveUrl = localDrive || String(current.driveUrl ?? '').trim();
  if (!driveUrl) missingLinks++;

  const localVideos = (lesson.videos ?? [])
    .filter((video) => /^https?:/i.test(video.src))
    .map((video) => ({
      title: video.title,
      src: video.src,
      kind: video.kind ?? 'url',
    }));
  const videos = localVideos.length ? localVideos : (current.videos ?? []);

  // Remove data from the earlier Firestore-PDF design if it exists.
  const legacyChunks = await ref.collection('pdfChunks').listDocuments();
  await Promise.all(legacyChunks.map((doc) => doc.delete()));
  await ref.collection('pdfData').doc('main').delete();

  const pages =
    args['refresh-pages'] === 'true' || !Array.isArray(current.pages) || !current.pages.length
      ? lesson.pages
      : current.pages;
  const practicePages =
    args['refresh-pages'] === 'true' || !Array.isArray(current.practicePages)
      ? (lesson.practicePages ?? [])
      : current.practicePages;

  const data = {
    number: lesson.number,
    title: lesson.title,
    titleHi: lesson.titleHi ?? '',
    date: lesson.date ?? '',
    taal: lesson.taal ?? [],
    topics: lesson.topics ?? [],
    tags: lesson.tags ?? [],
    keywords: lesson.keywords ?? [],
    aka: lesson.aka ?? [],
    summary: lesson.summary ?? '',
    notes: lesson.notes ?? '',
    published: existing.exists ? current.published === true : true,
    pageCount: lesson.pageCount,
    pages,
    practicePages,
    driveUrl,
    videos,
    updatedAt: Timestamp.now(),
  };

  await ref.set(data);

  // Full-page images for the practice view.
  const lessonDir = path.join('public', 'lessons', lesson.id);
  const pageFiles = fs.existsSync(lessonDir)
    ? fs
        .readdirSync(lessonDir)
        .filter((file) => /^page-\d+\.png$/i.test(file))
        .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]))
    : [];

  const existingPageImages = await ref.collection('pageImages').listDocuments();
  await Promise.all(existingPageImages.map((doc) => doc.delete()));

  for (let i = 0; i < pageFiles.length; i += 20) {
    const batch = db.batch();
    pageFiles.slice(i, i + 20).forEach((file, offset) => {
      const n = i + offset + 1;
      const data = fs.readFileSync(path.join(lessonDir, file)).toString('base64');
      batch.set(ref.collection('pageImages').doc(String(n).padStart(4, '0')), {
        n,
        mime: 'image/png',
        data,
      });
    });
    await batch.commit();
  }

  console.log(
    `seeded lesson ${lesson.id}` +
      (driveUrl ? '' : ' (no driveUrl: add it in #/manage)') +
      (pageFiles.length ? ` + ${pageFiles.length} page image(s)` : ''),
  );
}

if (missingLinks) {
  console.warn(`\n${missingLinks} lesson(s) have no driveUrl. Add them in #/manage or create drive-links.json.`);
}

if (args.admin) {
  const user = await getAuth().getUserByEmail(args.admin);
  await db.collection('users').doc(user.uid).set(
    {
      email: user.email ?? args.admin,
      displayName: user.displayName ?? args.admin,
      role: 'admin',
      status: 'active',
      access: { maxLesson: 1000 },
      createdAt: Timestamp.now(),
    },
    { merge: true },
  );
  console.log(`promoted ${args.admin} (${user.uid}) to admin`);
}

console.log('done');
