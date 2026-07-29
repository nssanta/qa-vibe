import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const search = spawnSync(
  process.platform === 'win32' ? 'rg.exe' : 'rg',
  ['-n', 'test\\.fixme|@quarantine', 'tests'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
);
const forbidden = (search.stdout || '').trim();

if (forbidden) {
  console.error('[SUITE_AUDIT] В acceptance остались fixme/quarantine:\n' + forbidden);
  process.exit(1);
}

const manifest = JSON.parse(await readFile('suite-manifest.json', 'utf8'));
console.log(
  `[SUITE_AUDIT] acceptance projects=${manifest.acceptanceProjects.length}; ` +
    `non-tests=${manifest.nonAcceptance.length}; executed known defects=${manifest.expectedFailures?.length ?? 0}`,
);
console.log('[SUITE_AUDIT] PASS');
