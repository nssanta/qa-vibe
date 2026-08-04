import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import process from 'node:process';

/**
 * Stable test numbering shared by the runner and `npm run list`.
 *
 * Playwright's own console numbering counts tests as they EXECUTE, so it shifts
 * whenever a filter is applied — useless for "re-run number 89". Instead we ask
 * Playwright to enumerate the suite (`--list --reporter=json`) and number that
 * enumeration. The same catalog is used to print the final report, so a number
 * shown after a run always refers to the same test and can be fed straight back
 * via `--only`.
 */

/** Slashes to forward form, so Windows and POSIX paths compare equal. */
export const posixPath = (value) => String(value ?? '').split('\\').join('/');

/** Walk the JSON report tree in its natural (file → spec → project) order. */
function walk(suite, parents, file, out) {
  // A file-level suite repeats its path as the title, and that duplicate must be
  // dropped — `where` already shows the file. Compared through posixPath()
  // because on Windows Playwright writes the title with backslashes and `file` with
  // forward ones: the raw comparison then saw two different strings, kept the
  // path inside the test title, and the live reporter (which builds the title
  // from TestCase, without any path) never matched this catalog — every line
  // printed "?" instead of its number on a Windows run, 2026-07-31.
  const ownTitle = suite.title && posixPath(suite.title) !== posixPath(suite.file) ? suite.title : '';
  const path = ownTitle ? [...parents, ownTitle] : parents;
  for (const spec of suite.specs || []) {
    for (const test of spec.tests || []) {
      out.push({
        project: test.projectName || '',
        file: spec.file || file || '',
        line: spec.line ?? 0,
        title: [...path, spec.title].filter(Boolean).join(' › '),
      });
    }
  }
  for (const child of suite.suites || []) walk(child, path, suite.file || file, out);
}

/** Unique key of a test across the whole suite. */
export function testKey(t) {
  // Slashes normalised on BOTH sides of every comparison. On Windows Playwright's
  // JSON report writes `web\auth\...` while a live TestCase's location, run through
  // path.relative(), also yields backslashes — but scripts/qa-reporter.mjs converts
  // its side to forward slashes. Without normalising here the two never matched on
  // a Windows machine and every live line printed "?" instead of its number, while
  // the final list (both sides from the same JSON) looked fine — exactly what a
  // 2026-07-28 Windows run showed.
  return `${t.project}|${posixPath(t.file)}:${t.line}|${t.title}`;
}

/**
 * Enumerate every test of the given projects, numbered from 1.
 * @param {string} root absolute path of the e2e directory
 * @param {string[]} projects acceptance project names
 * @returns {Promise<Array<{n:number, project:string, file:string, line:number, title:string}>>}
 */
export async function collectTests(root, projects) {
  const cli = resolve(root, 'node_modules', '@playwright', 'test', 'cli.js');
  const args = [cli, 'test', '--list', '--reporter=json', ...projects.flatMap((p) => ['--project', p])];
  const child = spawn(process.execPath, args, {
    cwd: root,
    // QA_LIST_ONLY tells qa-reporter.mjs to stay completely inert in this child.
    // `--reporter=json` above already replaces the configured reporter list on
    // its own (Playwright CLI reporters override, they don't merge), so the
    // live reporter never actually loads here — but that relies on CLI
    // internals the reporter can't see. The flag makes "no recursion" true by
    // construction instead of by coincidence, in case this ever runs some
    // other way (e.g. someone adds a reporter list that merges instead of
    // replacing).
    env: { ...process.env, QA_RUNNER: '1', QA_LIST_ONLY: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // setEncoding ОБЯЗАТЕЛЕН: без него `stdout += chunk` декодирует КАЖДЫЙ Buffer
  // отдельно, а труба режет поток по 65536 байт. Заголовки тестов русские, и
  // если граница чанка попадает на продолжающий байт UTF-8, символ бьётся на
  // два U+FFFD. JSON при этом остаётся валидным — ошибки нет, просто заголовок
  // в каталоге больше не равен живому, testKey() не совпадает, и у теста
  // печатается "?" вместо номера. Ровно тот симптом, что искали 2026-07-31.
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  // stderr копим, а не выбрасываем: без него падение перечисления доходит до
  // тестировщика как "no JSON" без причины (ошибка компиляции TS, битый путь).
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const exitCode = await new Promise((done) => child.once('close', done));

  // The JSON reporter may be preceded by plain log lines — take the JSON object.
  const start = stdout.indexOf('{');
  if (start < 0) {
    throw new Error(
      `playwright --list не дал JSON (код ${exitCode}): ${stderr.trim().slice(0, 500) || 'stderr пуст'}`,
    );
  }
  const report = JSON.parse(stdout.slice(start));
  const flat = [];
  for (const suite of report.suites || []) walk(suite, [], suite.file || '', flat);
  return flat.map((t, index) => ({ n: index + 1, ...t }));
}

/**
 * Parse `--only 12,88-90` out of the forwarded CLI args.
 * @returns {{numbers:number[]|null, rest:string[]}}
 */
export function parseOnly(argv) {
  const rest = [];
  const numbers = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let value = null;
    if (arg === '--only') {
      value = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--only=')) {
      value = arg.slice('--only='.length);
    } else {
      rest.push(arg);
      continue;
    }
    for (const part of value.split(',').map((p) => p.trim()).filter(Boolean)) {
      const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
      if (range) {
        const from = Number(range[1]);
        const to = Number(range[2]);
        for (let n = Math.min(from, to); n <= Math.max(from, to); n += 1) numbers.push(n);
      } else if (/^\d+$/.test(part)) {
        numbers.push(Number(part));
      } else {
        throw new Error(`--only: не понимаю "${part}" (нужны номера, например: 12,88-90)`);
      }
    }
  }
  return { numbers: numbers.length ? [...new Set(numbers)].sort((a, b) => a - b) : null, rest };
}
