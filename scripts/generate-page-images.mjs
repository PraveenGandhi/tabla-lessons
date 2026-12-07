#!/usr/bin/env node
/**
 * Render every lesson PDF page to a 200 DPI PNG for the full-screen practice view.
 *
 *   node scripts/generate-page-images.mjs
 *
 * Output: public/lessons/<id>/page-1.png, page-2.png, ...
 * The files live in the gitignored static content directory.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LESSONS = path.join('public', 'lessons');
const DPI = process.env.PAGE_DPI ?? '200';

if (!fs.existsSync(LESSONS)) {
  console.error('Missing public/lessons.');
  process.exit(1);
}

let lessons = 0;
let pages = 0;

for (const entry of fs.readdirSync(LESSONS, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(LESSONS, entry.name);
  const pdf = path.join(dir, 'lesson.pdf');
  if (!fs.existsSync(pdf)) continue;

  for (const file of fs.readdirSync(dir)) {
    if (/^page-\d+\.png$/i.test(file)) fs.rmSync(path.join(dir, file));
  }

  execFileSync('pdftoppm', ['-png', '-r', DPI, pdf, path.join(dir, 'page')], {
    stdio: 'ignore',
  });

  const count = fs
    .readdirSync(dir)
    .filter((file) => /^page-\d+\.png$/i.test(file)).length;
  lessons++;
  pages += count;
  console.log(`${entry.name}: ${count} page image(s)`);
}

console.log(`\nRendered ${pages} page(s) from ${lessons} lesson(s) at ${DPI} DPI.`);
