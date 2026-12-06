import fs from 'node:fs';
import path from 'node:path';
import {
  LESSONS_DIR,
  VIDEO_EXT,
  emptyMeta,
  ensureDirs,
  parseNumber,
  padId,
  readJson,
  slugify,
  titleFromFile,
  writeJson,
} from './lib.mjs';
import { buildIndex } from './build-index.mjs';

function usage() {
  console.log(`Add lessons to the library.

Usage:
  npm run import -- <file.pdf> [<file2.pdf> ...] [options]

Options:
  --video <file>   attach a video to the (single) lesson being imported
  --force          overwrite an existing lesson.pdf
  --no-index       only copy files, do not rebuild public/data/library.json

Videos sitting next to the PDF whose name starts with the same lesson number
("0027 - ...") are copied automatically. You can also drop extra .mp4/.mov
files into public/lessons/<id>/ later and run \`npm run index\`.`);
}

function parseArgs(argv) {
  const pdfs = [];
  const videos = [];
  let force = false;
  let index = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--video') {
      const value = argv[++i];
      if (!value) throw new Error('--video needs a file path');
      videos.push(value);
    } else if (arg === '--force') force = true;
    else if (arg === '--no-index') index = false;
    else if (arg === '-h' || arg === '--help') {
      usage();
      process.exit(0);
    } else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else pdfs.push(arg);
  }
  return { pdfs, videos, force, index };
}

function existingNumbers() {
  if (!fs.existsSync(LESSONS_DIR)) return [];
  return fs
    .readdirSync(LESSONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => Number(d.name.match(/\d+/)?.[0]))
    .filter(Number.isFinite);
}

function copyVideo(srcFile, targetDir, used) {
  const ext = path.extname(srcFile).toLowerCase();
  if (!VIDEO_EXT.has(ext)) throw new Error(`Not a supported video: ${srcFile}`);
  let name = path.basename(srcFile);
  if (used.has(name)) name = `${slugify(path.basename(srcFile, ext))}-${used.size + 1}${ext}`;
  used.add(name);
  fs.copyFileSync(srcFile, path.join(targetDir, name));
  return name;
}

function run() {
  const { pdfs, videos, force, index } = parseArgs(process.argv.slice(2));
  if (!pdfs.length) {
    usage();
    process.exit(1);
  }
  ensureDirs();

  const added = [];
  for (const pdf of pdfs) {
    const src = path.resolve(pdf);
    if (!fs.existsSync(src)) {
      console.error(`! missing: ${pdf}`);
      continue;
    }
    if (!src.toLowerCase().endsWith('.pdf')) {
      console.error(`! not a PDF: ${pdf}`);
      continue;
    }

    let number = parseNumber(src);
    if (!number) {
      number = Math.max(0, ...existingNumbers()) + 1;
      console.log(`  no number in filename, assigning #${number}`);
    }
    const id = padId(number);
    const dir = path.join(LESSONS_DIR, id);
    fs.mkdirSync(dir, { recursive: true });

    const pdfTarget = path.join(dir, 'lesson.pdf');
    if (fs.existsSync(pdfTarget) && !force) {
      console.error(`! ${id}/lesson.pdf already exists (use --force to replace)`);
    } else if (path.resolve(pdfTarget) !== src) {
      fs.copyFileSync(src, pdfTarget);
    }

    const metaFile = path.join(dir, 'meta.json');
    if (!fs.existsSync(metaFile)) {
      writeJson(metaFile, emptyMeta(number, titleFromFile(src)));
      console.log(`  created ${id}/meta.json — edit title, taal, topics, summary, notes`);
    }

    const usedVideos = new Set(
      fs.readdirSync(dir).filter((f) => VIDEO_EXT.has(path.extname(f).toLowerCase())),
    );
    const explicit = pdfs.length === 1 ? videos : [];
    for (const video of explicit) {
      const videoSrc = path.resolve(video);
      if (!fs.existsSync(videoSrc)) {
        console.error(`! missing video: ${video}`);
        continue;
      }
      copyVideo(videoSrc, dir, usedVideos);
    }

    // Auto-attach sibling videos named with the same lesson number.
    const srcDir = path.dirname(src);
    const stem = path.basename(src, path.extname(src));
    for (const sibling of fs.readdirSync(srcDir)) {
      const ext = path.extname(sibling).toLowerCase();
      if (!VIDEO_EXT.has(ext)) continue;
      const siblingPath = path.join(srcDir, sibling);
      if (!fs.statSync(siblingPath).isFile()) continue;
      const sameNumber =
        sibling.startsWith(id) ||
        sibling.includes(`#${number}`) ||
        (number && new RegExp(`(^|\\D)0*${number}(\\D|$)`).test(sibling));
      const sameStem = stem !== '' && sibling.toLowerCase().startsWith(stem.toLowerCase());
      if (!sameNumber && !sameStem) continue;
      if (usedVideos.has(sibling)) continue;
      copyVideo(siblingPath, dir, usedVideos);
      console.log(`  + video ${sibling}`);
    }

    added.push({ id, number, title: readJson(metaFile)?.title || titleFromFile(src) });
    console.log(`✓ #${number} → public/lessons/${id}/`);
  }

  if (!added.length) {
    console.error('Nothing imported.');
    process.exit(1);
  }

  if (index) buildIndex();
  else console.log(`\nRun \`npm run index\` to refresh the search index.`);

  console.log(`\nNext: open public/lessons/<id>/meta.json and add taal, topics, tags, summary, notes.`);
}

try {
  run();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
