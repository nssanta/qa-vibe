import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { collectTests } from './collect.mjs';

/**
 * Print the numbered catalog of the acceptance suite. These are exactly the
 * numbers the runner prints after a run and the ones `--only` accepts:
 *   npm run list
 *   npm run full -- --only 88,89
 */
const root = process.cwd();
const manifest = JSON.parse(await readFile(resolve(root, 'suite-manifest.json'), 'utf8'));
const tests = await collectTests(root, manifest.acceptanceProjects);

const filter = process.argv.slice(2).join(' ').trim().toLowerCase();
const shown = filter
  ? tests.filter((t) => `${t.project} ${t.file} ${t.title}`.toLowerCase().includes(filter))
  : tests;

for (const t of shown) {
  console.log(`${String(t.n).padStart(3, ' ')} [${t.project}] ${t.file}:${t.line} › ${t.title}`);
}
console.log(
  `\nвсего ${tests.length}${filter ? `, показано ${shown.length} по фильтру "${filter}"` : ''}` +
    '\nзапуск выбранных: npm run full -- --only 1,5,88-90',
);
