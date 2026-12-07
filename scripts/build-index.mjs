import fs from 'node:fs';
import path from 'node:path';
import {
  CACHE_DIR,
  LESSONS_DIR,
  LIBRARY_FILE,
  emptyMeta,
  ensureDirs,
  extractPages,
  listVideoFiles,
  parseNumber,
  readJson,
  titleFromFile,
  writeJson,
} from './lib.mjs';

const REQUIRED = ['taal', 'topics', 'tags', 'keywords', 'aka'];

function asArray(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function videoLabel(file) {
  let t = path.basename(file, path.extname(file));
  t = t.replace(/^\s*\d{1,4}\s*[-–—._]?\s*/, '');
  const suffix = t.match(/^(\d+)$/);
  if (suffix) return `Video ${suffix[1]}`;
  t = t.replace(/^[_\-–—\s]+/, '').trim();
  return t || 'Video';
}

function firstPdf(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.pdf'))
    .sort((a, b) => {
      if (a === 'lesson.pdf') return -1;
      if (b === 'lesson.pdf') return 1;
      return a.localeCompare(b);
    })[0];
}

function loadOrCreateMeta(dir, id, number, pdfName) {
  const metaFile = path.join(dir, 'meta.json');
  const existing = readJson(metaFile);
  if (existing) return { meta: existing, created: false };

  const meta = emptyMeta(number, titleFromFile(pdfName));
  writeJson(metaFile, meta);
  return { meta, created: true };
}

export function buildIndex({ quiet = false } = {}) {
  ensureDirs();
  if (!fs.existsSync(LESSONS_DIR)) {
    writeJson(LIBRARY_FILE, { generatedAt: new Date().toISOString(), lessons: [] });
    return { lessonCount: 0, pageCount: 0, videoCount: 0, bytes: 0 };
  }

  const lessons = [];
  const warnings = [];
  let extracted = 0;

  for (const entry of fs.readdirSync(LESSONS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(LESSONS_DIR, entry.name);
    const pdfName = firstPdf(dir);
    if (!pdfName) continue;

    const id = entry.name;
    const numFromId = Number(id.match(/\d+/)?.[0] ?? '') || null;
    const number = numFromId ?? parseNumber(pdfName) ?? lessons.length + 1;

    const { meta, created } = loadOrCreateMeta(dir, id, number, pdfName);
    if (created) warnings.push(`${id}: created meta.json stub — add taal/topics/summary`);

    const { pages, cached } = extractPages(path.join(dir, pdfName), id);
    if (!cached) extracted++;

    const pageImages = fs
      .readdirSync(dir)
      .filter((file) => /^page-\d+\.png$/i.test(file))
      .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]))
      .map((file) => `lessons/${id}/${file}`);

    const listed = (Array.isArray(meta.videos) ? meta.videos : []).map((v) =>
      typeof v === 'string' ? { title: '', file: v } : v,
    );
    const listedFiles = new Set(listed.map((v) => v.file).filter(Boolean));
    const discovered = listVideoFiles(dir).filter((file) => !listedFiles.has(file));

    const videos = [
      ...listed.map((v) => {
        if (v.url) return { title: v.title || 'Video', src: v.url };
        const file = v.file || v.src;
        return { title: v.title || path.basename(file, path.extname(file)), src: `lessons/${id}/${file}` };
      }),
      ...discovered.map((file) => ({
        title: videoLabel(file),
        src: `lessons/${id}/${file}`,
      })),
    ];

    const fallbackTitle = titleFromFile(pdfName);
    const base = {
      ...emptyMeta(number, fallbackTitle),
      ...meta,
      title: String(meta.title || fallbackTitle).trim(),
      id,
      number: Number(meta.number) || number,
      titleHi: String(meta.titleHi ?? '').trim(),
      date: String(meta.date ?? '').trim(),
      summary: String(meta.summary ?? '').trim(),
      notes: String(meta.notes ?? '').trim(),
      driveUrl: String(meta.driveUrl ?? '').trim(),
      pdf: `lessons/${id}/${pdfName}`,
      pageCount: pages.length,
      pages,
      pageImages,
      videos,
    };
    for (const key of REQUIRED) base[key] = asArray(base[key]);
    lessons.push(base);
  }

  lessons.sort((a, b) => a.number - b.number);
  const previous = readJson(LIBRARY_FILE);
  const generatedAt =
    previous && JSON.stringify(previous.lessons) === JSON.stringify(lessons)
      ? previous.generatedAt
      : new Date().toISOString();
  const library = { generatedAt, lessons };
  writeJson(LIBRARY_FILE, library, false);

  const bytes = fs.statSync(LIBRARY_FILE).size;
  const pageCount = lessons.reduce((n, l) => n + l.pageCount, 0);
  const videoCount = lessons.reduce((n, l) => n + l.videos.length, 0);

  if (!quiet) {
    const size = bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
    console.log(
      `Indexed ${lessons.length} lesson${lessons.length === 1 ? '' : 's'}, ${pageCount} pages, ` +
        `${videoCount} video${videoCount === 1 ? '' : 's'} → public/data/library.json (${size})` +
        (extracted ? ` [${extracted} PDF${extracted === 1 ? '' : 's'} extracted]` : ' [text cached]'),
    );
    for (const warning of warnings) console.warn(`  ! ${warning}`);
  }

  return { lessonCount: lessons.length, pageCount, videoCount, bytes };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    buildIndex();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

// Keep the cache directory tracked in git even when empty.
fs.mkdirSync(CACHE_DIR, { recursive: true });
