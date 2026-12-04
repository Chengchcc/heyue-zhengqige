#!/usr/bin/env bun
/**
 * Assemble 5 section files (chXX-s01.md .. chXX-s05.md) into a single chapter file (chXX.md).
 *
 * Usage:
 *   bun scripts/assemble-chapter.ts vol1 ch01 "第1回 海运抄家盐仓火，青衫执事入太湖"
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [vol, ch, title] = process.argv.slice(2);
if (!vol || !ch || !title) {
  console.error('Usage: bun scripts/assemble-chapter.ts <vol1..vol5> <ch01..ch50> "<Chapter Title>"');
  process.exit(1);
}

const root = resolve(import.meta.dir, '..');
const dir = join(root, 'drafts', vol);
const parts: string[] = [];

for (let s = 1; s <= 5; s++) {
  const f = join(dir, `${ch}-s0${s}.md`);
  if (!existsSync(f)) {
    console.error(`Missing section file: ${f}`);
    process.exit(1);
  }
  const raw = readFileSync(f, 'utf8').trim();
  // Strip per-section H1 so the assembled chapter has exactly one H1 and clean * * * breaks.
  const body = raw.replace(/^#\s+[^\n]*\n+/, '').trim();
  parts.push(body);
}

const outPath = join(dir, `${ch}.md`);
const assembled = `# ${title}\n\n${parts.join('\n\n* * *\n\n')}\n`;
writeFileSync(outPath, assembled, 'utf8');
console.log(`Assembled ${outPath} (${assembled.replace(/\s+/g, '').length} chars)`);
