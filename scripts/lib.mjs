import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LESSONS_DIR = path.join(ROOT, 'public', 'lessons');
export const DATA_DIR = path.join(ROOT, 'public', 'data');
export const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
export const CACHE_DIR = path.join(ROOT, 'scripts', '.cache');

export const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv']);

export function ensureDirs() {
  for (const dir of [LESSONS_DIR, DATA_DIR, CACHE_DIR]) fs.mkdirSync(dir, { recursive: true });
}

export function padId(n) {
  return String(n).padStart(4, '0');
}

/** Pull the lesson number out of "0027 - Lesson #27.pdf", "Lesson 27.pdf", "27.pdf". */
export function parseNumber(text) {
  const base = path.basename(text, path.extname(text));
  const m =
    base.match(/^\s*(\d{1,4})\b/) ||
    base.match(/\blesson\s*#?\s*(\d{1,4})\b/i) ||
    base.match(/#\s*(\d{1,4})\b/);
  return m ? Number(m[1]) : null;
}

/** Human title from a filename, used only when meta.json has none. */
export function titleFromFile(file) {
  const base = path.basename(file, path.extname(file));
  const number = parseNumber(base);
  let t = base
    .replace(/_?KulPrashMusic/gi, '')
    .replace(/^\s*\d{1,4}\s*[-–—.]?\s*/, '')
    .trim();

  if (number) {
    t = t
      .replace(new RegExp(`^.*?lessons?\\s*#?\\s*${number}\\s*[-–—]?\\s*`, 'i'), '')
      .replace(/^[\s_\-–—]+/, '')
      .trim();
    if (!t || !/[A-Za-z\u0900-\u097F]/.test(t)) return `Tabla Lesson ${number}`;
  }

  return t || (number ? `Tabla Lesson ${number}` : base);
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'video';
}

export function emptyMeta(number, title) {
  return {
    number,
    title,
    titleHi: '',
    date: '',
    taal: [],
    topics: [],
    tags: [],
    keywords: [],
    aka: [],
    summary: '',
    notes: '',
    driveUrl: '',
  };
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value, pretty = true) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, pretty ? 2 : 0) + '\n');
}

/**
 * Extract one string per PDF page with pdftotext -layout, cached by
 * (size, mtime). Returns { pages, pageCount }.
 */
export function extractPages(pdfPath, cacheKey) {
  const stat = fs.statSync(pdfPath);
  const cacheFile = path.join(CACHE_DIR, `${cacheKey}.json`);
  const cached = readJson(cacheFile);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return { pages: cached.pages, pageCount: cached.pages.length, cached: true };
  }

  let raw;
  try {
    raw = execFileSync('pdftotext', ['-layout', pdfPath, '-'], {
      maxBuffer: 64 * 1024 * 1024,
      encoding: 'utf8',
    });
  } catch (err) {
    throw new Error(
      `pdftotext failed for ${pdfPath}. Install poppler (Arch: sudo pacman -S poppler).\n${err.message}`,
    );
  }

  const pages = raw
    .replace(/\r\n?/g, '\n')
    .split('\f')
    .map((page) =>
      page
        .split('\n')
        .map((line) => line.replace(/[ \t]+$/g, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    );
  while (pages.length && pages[pages.length - 1] === '') pages.pop();

  writeJson(cacheFile, { size: stat.size, mtimeMs: stat.mtimeMs, pages });
  return { pages, pageCount: pages.length, cached: false };
}

export function listVideoFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && VIDEO_EXT.has(path.extname(d.name).toLowerCase()))
    .map((d) => d.name)
    .sort();
}
