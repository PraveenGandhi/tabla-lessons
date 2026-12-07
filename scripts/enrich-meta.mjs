#!/usr/bin/env node
/**
 * Fill taal / topics / summary on imported meta.json files from the PDF text.
 * It never overwrites fields that are already set.
 *
 *   node scripts/enrich-meta.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LESSONS = path.join('public', 'lessons');

const TAALS = [
  [/taal\s+dadra|ताल\s*दादरा/i, 'Dadra'],
  [/taal\s+teental|teen\s*taal|tintal|तीनताल|ताल\s*नताल/i, 'Teen Taal'],
  [/taal\s+jhaptal|jhap\s*taal|झपताल/i, 'Jhaptal'],
  [/taal\s+rupak|रूपक/i, 'Rupak'],
  [/taal\s+deepchandi|दीपचंदी/i, 'Deepchandi'],
  [/taal\s+addha|अद्धा/i, 'Addha'],
  [/taal\s+chautal|चौताल/i, 'Chautal'],
  [/taal\s+dhamar|धमार/i, 'Dhamar'],
  [/taal\s+punjabi|पंजाबी/i, 'Punjabi'],
  [/taal\s+sultaal|सुलताल/i, 'Sultaal'],
  [/taal\s+tivra|तीव्र/i, 'Tivra'],
  [/taal\s+ada\s+chautal|आड़ा\s*चौताल/i, 'Ada Chautal'],
  [/taal\s+jhoomra|झूमरा/i, 'Jhoomra'],
  [/taal\s+kehrwa|kehrawa|कहरवा/i, 'Kehrwa'],
];

const TOPICS = [
  [/kayda|kayada|कायदा|क़ायदा|क़ायदा/i, 'Kayda'],
  [/tukra|tukda|तुकड़ा|तुकड़ा/i, 'Tukra'],
  [/tihai|तिहाई/i, 'Tihai'],
  [/chakradar|chakradhar|चक्रधार/i, 'Chakradar'],
  [/farmaishi|फ़रमाइशी|फरमाइशी/i, 'Farmaishi'],
  [/uthan|उठान/i, 'Uthan'],
  [/mukhra|मुखड़ा|मुखड़ा/i, 'Mukhra'],
  [/paran|परन/i, 'Paran'],
  [/rela|रेला/i, 'Rela'],
  [/palta|पलटा/i, 'Palta'],
  [/laggi|लग्गी/i, 'Laggi'],
  [/\bladi\b|लड़ी/i, 'Ladi'],
  [/peskar|पेशकार/i, 'Peskar'],
  [/theka|ठेका/i, 'Theka'],
  [/variation|प्रकार/i, 'Variation'],
  [/\bgat\b|गत\b/i, 'Gat'],
];

const AKAS = {
  'Teen Taal': ['Teental', 'Tintal'],
  Dadra: ['Dadra'],
};

let changed = 0;

for (const entry of fs.readdirSync(LESSONS, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(LESSONS, entry.name);
  const metaFile = path.join(dir, 'meta.json');
  const pdf = path.join(dir, 'lesson.pdf');
  if (!fs.existsSync(metaFile) || !fs.existsSync(pdf)) continue;

  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  if ((meta.taal ?? []).length) continue; // already curated

  let text = '';
  try {
    text = execFileSync('pdftotext', ['-layout', pdf, '-'], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    continue;
  }

  const firstPage = text.split('\f')[0] ?? text;
  const taal = TAALS.find(([pattern]) => pattern.test(firstPage))?.[1] ?? '';
  const topics = TOPICS.filter(([pattern]) => pattern.test(text)).map(([, name]) => name);
  if (!taal && !topics.length) continue;

  if (!(meta.taal ?? []).length && taal) meta.taal = [taal];
  if (!(meta.topics ?? []).length && topics.length) meta.topics = topics;
  if (!(meta.aka ?? []).length && AKAS[taal]) meta.aka = AKAS[taal];
  if (!meta.summary?.trim()) {
    meta.summary = [`Taal ${taal || 'unknown'}`, ...topics].filter(Boolean).join(' · ');
  }
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');
  console.log(`${entry.name}: ${taal || '—'} · ${topics.join(', ') || '—'}`);
  changed++;
}

console.log(`\nUpdated ${changed} lesson metadata file(s).`);
