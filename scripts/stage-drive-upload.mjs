#!/usr/bin/env node
/**
 * Build the local Drive upload staging tree from public/lessons.
 *
 *   ~/Downloads/tabla-lessons-drive/
 *     upload/<lesson>/            PDFs + videos only (rclone uploads this)
 *     practice-images/<lesson>/   page-N.png (local/Firestore; not uploaded)
 *     metadata/<lesson>/meta.json
 *     data/library.json
 *     manifest.json
 *     README.md
 *
 * Files from public/lessons are hard-linked where possible (same filesystem),
 * otherwise copied. The source app keeps its files.
 *
 *   node scripts/stage-drive-upload.mjs
 *   node scripts/stage-drive-upload.mjs --dest /path/to/staging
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

const sourceRoot = path.resolve(args.source ?? 'public/lessons');
const destRoot = path.resolve(
  args.dest ?? path.join(os.homedir(), 'Downloads', 'tabla-lessons-drive'),
);
const uploadRoot = path.join(destRoot, 'upload');
const practiceRoot = path.join(destRoot, 'practice-images');
const metadataRoot = path.join(destRoot, 'metadata');

if (!fs.existsSync(sourceRoot)) {
  console.error(`Missing source directory: ${sourceRoot}`);
  process.exit(1);
}

const libraryPath = path.resolve('public/data/library.json');
const library = fs.existsSync(libraryPath)
  ? JSON.parse(fs.readFileSync(libraryPath, 'utf8'))
  : { lessons: [] };
const lessonById = new Map(library.lessons.map((lesson) => [lesson.id, lesson]));

const libraryDrive = new Map();
for (const lesson of library.lessons) {
  if (lesson.driveUrl) libraryDrive.set(lesson.id, lesson.driveUrl);
}

const existingLinksPath = path.join(destRoot, 'existing-links.json');
const existingLinks = fs.existsSync(existingLinksPath)
  ? JSON.parse(fs.readFileSync(existingLinksPath, 'utf8'))
  : {};

function existingDrive(id) {
  return libraryDrive.get(id) ?? existingLinks[id]?.driveUrl ?? '';
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function place(source, destination) {
  ensureDir(path.dirname(destination));
  fs.rmSync(destination, { force: true });
  try {
    fs.linkSync(source, destination);
    return 'link';
  } catch {
    fs.copyFileSync(source, destination);
    return 'copy';
  }
}

function listFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && predicate(entry.name))
    .map((entry) => entry.name)
    .sort();
}

const lessonDirs = fs
  .readdirSync(sourceRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^\d{4}$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();

if (!lessonDirs.length) {
  console.error(`No lesson directories in ${sourceRoot}`);
  process.exit(1);
}

ensureDir(uploadRoot);
ensureDir(practiceRoot);
ensureDir(metadataRoot);

const lessons = [];
const counts = { pdfs: 0, videos: 0, pages: 0, metadata: 0 };

for (const id of lessonDirs) {
  const sourceDir = path.join(sourceRoot, id);
  const uploadDir = path.join(uploadRoot, id);
  const practiceDir = path.join(practiceRoot, id);
  const metaDir = path.join(metadataRoot, id);
  const lesson = lessonById.get(id);
  const pdfSource = path.join(sourceDir, 'lesson.pdf');
  const videoNames = listFiles(sourceDir, (name) => /\.(mp4|mov|m4v)$/i.test(name));
  const pageNames = listFiles(sourceDir, (name) => /^page-\d+\.png$/i.test(name)).sort(
    (a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]),
  );
  const metaSource = path.join(sourceDir, 'meta.json');
  const existingDriveUrl = existingDrive(id);
  const includeUpload = !existingDriveUrl || args['replace-existing'] === 'true';
  if (!includeUpload) fs.rmSync(uploadDir, { recursive: true, force: true });


  const pdfName = fs.existsSync(pdfSource) ? `${id}.pdf` : null;
  if (includeUpload && pdfName) {
    place(pdfSource, path.join(uploadDir, pdfName));
    counts.pdfs++;
  }

  if (includeUpload) {
    for (const name of videoNames) {
      place(path.join(sourceDir, name), path.join(uploadDir, name));
      counts.videos++;
    }
  }

  for (const name of pageNames) {
    place(path.join(sourceDir, name), path.join(practiceDir, name));
    counts.pages++;
  }

  if (fs.existsSync(metaSource)) {
    place(metaSource, path.join(metaDir, 'meta.json'));
    counts.metadata++;
  }

  lessons.push({
    id,
    driveFolder: `Tabla Lessons/${id}`,
    pdf: includeUpload && pdfName ? `${id}/${pdfName}` : null,
    videos: includeUpload ? videoNames.map((name) => `${id}/${name}`) : [],
    pages: pageNames.map((name) => `practice-images/${id}/${name}`),
    pageCount: pageNames.length,
    title: lesson?.title ?? '',
    upload: includeUpload,
    existingDriveUrl,
    publishAction: existingDriveUrl
      ? includeUpload
        ? 'replace-with-fresh'
        : 'preserve-existing'
      : 'upload-and-link',
  });
}

ensureDir(path.join(destRoot, 'data'));
if (fs.existsSync(libraryPath)) {
  fs.copyFileSync(libraryPath, path.join(destRoot, 'data', 'library.json'));
}

const manifest = {
  generatedAt: new Date().toISOString(),
  sourceRoot,
  uploadRoot,
  practiceRoot,
  remote: 'gdrive:Tabla Lessons',
  rcloneCopy: `rclone copy "${uploadRoot}" "gdrive:Tabla Lessons" --progress`,
  counts,
  lessons,
};
fs.writeFileSync(path.join(destRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const readme = `# Tabla Lessons — Drive staging

Generated from \`${path.relative(process.cwd(), sourceRoot)}\` on ${new Date().toISOString()}.

## Upload only \`upload/\`

\`\`\`bash
rclone copy "${uploadRoot}" "gdrive:Tabla Lessons" --progress
\`\`\`

This creates per-lesson folders:

\`\`\`
Tabla Lessons/0001/0001.pdf
Tabla Lessons/0001/0001-1.mp4
Tabla Lessons/0002/0002.pdf
...
\`\`\`

Share each **lesson folder** with the students allowed to access that lesson. Do not share the
parent \`Tabla Lessons\` folder; that would grant every lesson. Do not use “anyone with the link”.

## Not uploaded to Drive

- \`practice-images/<lesson>/page-N.png\` — used by the app practice view; live Firestore already
  holds base64 copies under \`lessons/<id>/pageImages\`.
- \`metadata/<lesson>/meta.json\` — local lesson metadata.
- \`data/library.json\` — static library snapshot.

## Drive account and links

rclone must be authenticated to the **new Google Drive account** before uploading:

\`\`\`bash
rclone config disconnect gdrive:
rclone config reconnect gdrive: --auth-no-open-browser
rclone lsd gdrive:
rclone about gdrive:
\`\`\`

Open the printed URL in a private window signed into the new account.

This staging tree was built for a fresh-link migration. Any old
\`existing-links.json\` is archived as \`existing-links.old-account.json\`; it is not read.
Every lesson is uploaded and every Firestore link is replaced after upload.

## After upload

\`\`\`bash
rclone lsjson "gdrive:Tabla Lessons" --recursive > drive-files.json
\`\`\`

The publish script will map \`0001/0001.pdf\` to \`driveUrl\`, and each video to \`videos[]\` with
\`kind: "drive"\`, then patch Firestore without overwriting \`practicePages\`, \`published\`, or other
admin edits.
`;
fs.writeFileSync(path.join(destRoot, 'README.md'), readme);

console.log(`Staged ${lessons.length} lessons in ${destRoot}`);
console.log(
  `  PDFs: ${counts.pdfs}, videos: ${counts.videos}, page images: ${counts.pages}, metadata: ${counts.metadata}`,
);
console.log(`  Upload: ${uploadRoot}`);
console.log(`  Practice images (not uploaded): ${practiceRoot}`);
