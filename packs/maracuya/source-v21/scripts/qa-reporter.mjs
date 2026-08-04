import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import process from 'node:process';
import { collectTests, testKey } from './collect.mjs';

/**
 * Live per-test console output that numbers each line with the SAME stable
 * catalog number as `npm run list` and the final report in run-qa.mjs.
 *
 * The built-in `list` reporter numbers console LINES in execution order, so a
 * retried test prints under a brand-new number each time (35 on the first
 * try, 36 on the retry) — that number has nothing to do with the catalog
 * number `--only` accepts, it just counts lines. A tester would read a number
 * off the scrolling log, feed it back into `--only N`, and land on a
 * completely different test. This reporter looks up the exact catalog
 * collectTests()/testKey() build for `npm run list` and the final report, so
 * a number seen scrolling by is always the same test `--only` would pick.
 */

/** Per-attempt icon. Only three requested; timedOut/interrupted read as a
 *  failure too — none of them are "passed" or "skipped". */
// Классическая консоль Windows (conhost — то, что открывается при запуске
// cmd.exe напрямую) не имеет глифов ✘ и ⟳ в Consolas/Lucida Console: вместо
// них рисуются пустые прямоугольники, и в логе на 200 строк «прошло» уже не
// отличить от «упало». В Windows Terminal (переменная WT_SESSION) шрифтовой
// фолбэк есть, там оставляем символы.
const asciiIcons = process.platform === 'win32' && !process.env.WT_SESSION;
const ICONS = asciiIcons
  ? { passed: '[ok]', failed: '[FAIL]', timedOut: '[FAIL]', interrupted: '[FAIL]', skipped: '[skip]' }
  : { passed: '✓', failed: '✘', timedOut: '✘', interrupted: '✘', skipped: '−' };

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** Mirror Playwright's own JSON-report path handling (toPosixPath) so a live
 *  test's key matches the catalog's key on Windows too — path.relative() on
 *  its own would leave backslashes here, but collectTests() reads its `file`
 *  values out of a JSON report that Playwright always writes with forward
 *  slashes regardless of OS. Without this, numbers would silently show as
 *  "?" for every test on a Windows tester's machine. */
function toPosixPath(value) {
  return value.split('\\').join('/');
}

/** Rebuild the same `describe › describe › title` string collect.mjs's
 *  walk() produces from the JSON report, but from the live Suite chain.
 *  Only `describe` suites contribute a segment — the file suite's own title
 *  IS the file path, which walk() deliberately excludes (ownTitle check), so
 *  stop there instead of positionally guessing how deep the file/project
 *  suites are. */
function fullTitle(test) {
  const parts = [];
  for (let suite = test.parent; suite && suite.type === 'describe'; suite = suite.parent) {
    if (suite.title) parts.unshift(suite.title);
  }
  parts.push(test.title);
  return parts.join(' › ');
}

/**
 * @implements {import('@playwright/test/reporter').Reporter}
 */
export default class QaReporter {
  constructor() {
    // Set by collect.mjs around its OWN `--list` enumeration child (see the
    // comment there) — belt-and-suspenders against this reporter ever
    // re-entering collectTests() from inside that child. Everything below is
    // already safe without this flag (see the two notes further down), but
    // the flag makes that true by construction rather than by relying on
    // either of those behaviors staying true across a Playwright upgrade.
    this._silent = process.env.QA_LIST_ONLY === '1';
    this._rootDir = null;
    this._catalogPromise = null;
    // onTestEnd below is fire-and-forget (see its comment), which means a run
    // that finishes fast — e.g. the very last test, or a whole run of trivial
    // unit tests — can have Playwright exit before a pending print's own
    // catalog lookup resolves, silently dropping the line. Tracked here and
    // drained in onExit(), which Playwright DOES await.
    this._pending = new Set();
  }

  onBegin(config) {
    if (this._silent) return;
    // Captured once and reused in _printLine to turn a live test's absolute
    // location.file into the same repo-relative form collectTests() reads
    // out of the JSON report — the two must match for testKey() to line up.
    this._rootDir = config.rootDir;
  }

  onTestEnd(test, result) {
    if (this._silent) return;
    // Fire-and-forget: onTestEnd isn't awaited by Playwright (unlike onEnd),
    // so print once the memoized catalog lookup resolves instead of making
    // this method async. Safe to build the catalog lazily here rather than in
    // onBegin: onBegin also fires for `playwright test --list` (nothing runs,
    // but the hook still does), while onTestEnd only ever fires once a test
    // actually executes — which `--list` never does. So a bare `--list` run
    // never spawns collectTests()'s child at all, catalog or no catalog flag.
    const task = this._printLine(test, result).catch((error) => {
      console.error(`[QA_REPORTER] ${error.message}`);
    });
    this._pending.add(task);
    task.finally(() => this._pending.delete(task));
  }

  async onExit() {
    if (this._silent) return;
    // Let every in-flight _printLine catch up before the process actually
    // exits — see the constructor note on why this can otherwise drop lines.
    await Promise.allSettled([...this._pending]);
  }

  async _ensureCatalog() {
    if (!this._catalogPromise) this._catalogPromise = this._loadCatalog();
    return this._catalogPromise;
  }

  async _loadCatalog() {
    const root = process.cwd();
    try {
      const manifest = JSON.parse(await readFile(resolve(root, 'suite-manifest.json'), 'utf8'));
      const catalog = await collectTests(root, manifest.acceptanceProjects);
      return new Map(catalog.map((t) => [testKey(t), t.n]));
    } catch (error) {
      // A dead catalog must not take the run down with it — every line just
      // prints "?" instead of a number until this is fixed (same spirit as
      // the missing-number fallback below, just for the whole run at once).
      console.error(`[QA_REPORTER] каталог недоступен, номера будут "?": ${error.message}`);
      return new Map();
    }
  }

  async _printLine(test, result) {
    const numberByKey = await this._ensureCatalog();
    const project = test.parent?.project()?.name ?? '';
    const file =
      this._rootDir != null ? toPosixPath(relative(this._rootDir, test.location.file)) : test.location.file;
    const line = test.location.line;
    const title = fullTitle(test);
    // A test absent from the acceptance catalog (e.g. `setup`/demo projects,
    // or the suite changed between listing and running) has no stable number
    // to show — print "?" rather than guess or throw.
    const n = numberByKey.get(testKey({ project, file, line, title }));
    const icon = ICONS[result.status] ?? '?';
    const number = String(n ?? '?').padStart(3, ' ');
    const timing = result.status === 'skipped' ? 'не выполнялся' : seconds(result.duration);
    const bits = [`${icon}  ${number} [${project}] ${file}:${line} › ${title}`];
    // Only retries get the suffix — the first attempt prints bare, same as
    // the numbering itself never changing across attempts of one test.
    if (result.retry > 0) bits.push(`(попытка ${result.retry + 1}/${test.retries + 1})`);
    bits.push(`(${timing})`);
    console.log(bits.join(' '));
  }
}
