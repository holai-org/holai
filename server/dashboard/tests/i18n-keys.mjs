/**
 * Dashboard i18n: every shipped language covers the SAME key
 * set (missing keys would silently fall back to English mid-sentence).
 * Pure file test — no build needed:
 *   node tests/i18n-keys.js
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x)}` : ''}`)));

const file = new URL('../src/lib/i18n.ts', import.meta.url);
const require = createRequire(import.meta.url);
const src = fs.readFileSync(file, 'utf8');

// extract each language block: `const en: Dict = { ... };` lines with 'key': 'text'
// (values may contain {var} braces — the block ends at the line-level `};`)
const blocks = {};
for (const m of src.matchAll(/const (\w+): Dict = \{([\s\S]*?)\n\};/g)) {
  const [, lang, body] = m;
  const keys = [...body.matchAll(/'([\w.]+)'\s*:/g)].map((k) => k[1]);
  blocks[lang] = keys;
}

const LANG_CODES = ['en', 'ru', 'es', 'de', 'pl', 'fr', 'nl'];
for (const l of LANG_CODES) {
  check(`language block "${l}" exists`, blocks[l] && blocks[l].length > 0, Object.keys(blocks));
}

const enSet = new Set(blocks.en);
for (const l of LANG_CODES.slice(1)) {
  const missing = [...enSet].filter((k) => !blocks[l].includes(k));
  const extra = blocks[l].filter((k) => !enSet.has(k));
  check(`"${l}" covers every en key`, missing.length === 0, missing);
  check(`"${l}" has no stray keys`, extra.length === 0, extra);
}

// LANGS map lists exactly the translated languages (+ en)
const langs = [...src.matchAll(/^\s*(en|ru|es|de|pl|fr|nl):(?:\s+|'[\w.]+':\s+)/gm)].map((m) => m[1]);
check('LANGS selector covers all seven', LANG_CODES.every((x) => langs.includes(x)), langs);

// store wiring: browser autodetect + persistence key + $t derived export
check('lang autodetect + localStorage', src.includes("'holai_lang'") && src.includes('navigator.language'));
check('$t derived export', src.includes('export const t = derived'));

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall dashboard i18n checks passed');
process.exit(failures ? 1 : 0);
