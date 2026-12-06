import type { Lesson, Library } from './types';
import { escapeHtml, plural } from './util';

/**
 * Search normalization tuned for these PDFs:
 *  - Devanagari matras/nukta/virama are dropped, so a query typed with full
 *    orthography still matches text extracted in visual order (धा → ध, ती → त).
 *  - Devanagari digits become ASCII, Latin diacritics are stripped.
 *  - punctuation and whitespace collapse to single spaces.
 */
const MARKS =
  /[\u0300-\u036f\u0900-\u0903\u093a-\u094d\u0951-\u0957\u0962-\u0963\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const DEVANAGARI_DIGITS = '०१२३४५६७८९';

function normalizeChar(ch: string): string {
  let out = ch.normalize('NFKD').toLowerCase();
  if (out.length === 1 && DEVANAGARI_DIGITS.includes(out)) {
    out = String(DEVANAGARI_DIGITS.indexOf(out));
  }
  out = out.replace(MARKS, '');
  out = out.replace(/[^\p{L}\p{N}]+/gu, ' ');
  return out;
}

export interface Normalized {
  text: string;
  /** For each character of `text`, its UTF-16 offset in the source string. */
  map: number[];
}

export function normalizeWithMap(source: string): Normalized {
  const chunks: string[] = [];
  const positions: number[] = [];
  let offset = 0;
  for (const ch of source) {
    const norm = normalizeChar(ch);
    for (const c of norm) {
      chunks.push(c);
      positions.push(offset);
    }
    offset += ch.length;
  }

  let text = '';
  const map: number[] = [];
  for (let i = 0; i < chunks.length; i++) {
    if (chunks[i] === ' ') {
      if (!text || text.endsWith(' ')) continue;
      text += ' ';
      map.push(positions[i]);
    } else {
      text += chunks[i];
      map.push(positions[i]);
    }
  }
  while (text.endsWith(' ')) {
    text = text.slice(0, -1);
    map.pop();
  }
  return { text, map };
}

export function normalize(source: string): string {
  return normalizeWithMap(source).text;
}

export interface PageHit {
  page: number;
  html: string;
}

export interface SearchHit {
  lesson: Lesson;
  score: number;
  pages: PageHit[];
  titleMatch: boolean;
}

interface PreparedPage {
  n: number;
  source: string;
  norm: Normalized;
}

interface PreparedLesson {
  lesson: Lesson;
  title: string;
  meta: string;
  notes: string;
  all: string;
  pages: PreparedPage[];
}

const cache = new WeakMap<Library, PreparedLesson[]>();

function prepare(library: Library): PreparedLesson[] {
  const cached = cache.get(library);
  if (cached) return cached;

  const prepared = library.lessons.map((lesson) => {
    const title = normalize(
      [lesson.title, lesson.titleHi, lesson.aka.join(' '), String(lesson.number), `lesson ${lesson.number}`].join(' '),
    );
    const meta = normalize(
      [
        lesson.taal.join(' '),
        lesson.topics.join(' '),
        lesson.tags.join(' '),
        lesson.keywords.join(' '),
        lesson.summary,
        lesson.date,
      ].join(' '),
    );
    const notes = normalize(lesson.notes);
    const pages = lesson.pages.map((text, index) => ({
      n: index + 1,
      source: text,
      norm: normalizeWithMap(text),
    }));
    return {
      lesson,
      title,
      meta,
      notes,
      all: [title, meta, notes, ...pages.map((p) => p.norm.text)].join(' '),
      pages,
    };
  });

  cache.set(library, prepared);
  return prepared;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count++;
    from = at + needle.length;
    if (count > 50) return count;
  }
}

function makeSnippet(page: PreparedPage, tokens: string[]): string | null {
  let bestIndex = -1;
  let bestToken = '';
  for (const token of tokens) {
    const at = page.norm.text.indexOf(token);
    if (at !== -1 && (bestIndex === -1 || at < bestIndex)) {
      bestIndex = at;
      bestToken = token;
    }
  }
  if (bestIndex === -1) return null;

  const { map } = page.norm;
  const matchStart = map[bestIndex];
  let matchEnd = (map[Math.min(map.length - 1, bestIndex + bestToken.length - 1)] ?? matchStart) + 1;
  // Keep trailing matras/nukta/virama that normalization dropped, so the
  // highlight covers the whole visible syllable (केहरव → केहरवा).
  while (matchEnd < page.source.length && /[\u0900-\u0903\u093a-\u094d\u0951-\u0957\u0962-\u0963\u200c\u200d]/.test(page.source[matchEnd])) {
    matchEnd++;
  }
  const from = Math.max(0, matchStart - 120);
  const to = Math.min(page.source.length, matchEnd + 180);
  const raw = page.source.slice(from, to);
  const hitStart = Math.max(0, matchStart - from);
  const hitEnd = Math.min(raw.length, matchEnd - from);

  return (
    (from > 0 ? '…' : '') +
    escapeHtml(raw.slice(0, hitStart)) +
    '<mark>' +
    escapeHtml(raw.slice(hitStart, hitEnd)) +
    '</mark>' +
    escapeHtml(raw.slice(hitEnd)) +
    (to < page.source.length ? '…' : '')
  );
}

export function search(
  library: Library,
  query: string,
  limit = 40,
): { hits: SearchHit[]; total: number; pageMatches: number } {
  const tokens = normalize(query).split(' ').filter(Boolean);
  if (!tokens.length) return { hits: [], total: 0, pageMatches: 0 };

  const hits: SearchHit[] = [];
  let pageMatches = 0;
  for (const doc of prepare(library)) {
    if (tokens.some((token) => !doc.all.includes(token))) continue;

    let score = 0;
    let titleMatch = false;
    for (const token of tokens) {
      if (doc.title.includes(token)) {
        score += 50;
        titleMatch = true;
      }
      if (doc.meta.includes(token)) score += 18;
      score += Math.min(countOccurrences(doc.notes, token), 6) * 4;
    }

    const pageHits: SearchHit['pages'] = [];
    for (const page of doc.pages) {
      let pageScore = 0;
      for (const token of tokens) pageScore += countOccurrences(page.norm.text, token);
      if (!pageScore) continue;
      pageMatches++;
      score += Math.min(pageScore, 8);
      const snippet = makeSnippet(page, tokens);
      if (snippet) pageHits.push({ page: page.n, html: snippet });
    }
    pageHits.sort((a, b) => a.page - b.page);

    hits.push({ lesson: doc.lesson, score, pages: pageHits.slice(0, 3), titleMatch });
  }

  hits.sort((a, b) => b.score - a.score || a.lesson.number - b.lesson.number);
  return { hits: hits.slice(0, limit), total: hits.length, pageMatches };
}


export function resultSummary(total: number): string {
  return `${plural(total, 'lesson')} matched`;
}
