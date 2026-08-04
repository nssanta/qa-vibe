import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const search = spawnSync(
  process.platform === 'win32' ? 'rg.exe' : 'rg',
  ['-n', 'test\\.fixme|@quarantine', 'tests'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
);
// У ripgrep код 0 = нашёл, 1 = не нашёл, 2 = ошибка. Отсутствие бинаря (на
// Windows его нет по умолчанию и в devDependencies тоже) даёт status === null и
// НЕТ поля stdout — без этой проверки скрипт печатал "PASS", ничего не
// проверив, и тестировщик отчитывался чистым аудитом. Проверено 2026-07-31.
if (search.error || search.status === null || search.status > 1) {
  const reason = search.error?.code ?? `код ${search.status}`;
  console.error(
    `[SUITE_AUDIT] ripgrep недоступен (${reason}) — проверка НЕ выполнена. ` +
      'Установи ripgrep (Windows: winget install BurntSushi.ripgrep.MSVC) и повтори.',
  );
  process.exit(1);
}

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
