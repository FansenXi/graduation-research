import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// These baseline files are required even if one is accidentally removed.
const requiredNames = [
  'authored-display-projection',
  'authored-spatial',
  'authored-view-commands',
  'node-display-move',
  'copy-selection',
  'layer-authoring',
  'layer-workspace-session',
  'default-authoring',
  'default-layer-projection',
  'canvas-selection',
  'canvas-link',
  'spatial-selection-input',
  'layer-position-batch',
  'editor-test-gate',
].map(name => `${name}.test.mjs`);

// Discover runtime tests without relying on naming conventions for new features.
// Performance has a separate, explicitly reported execution path.
export const excludedRuntimeTests = ['performance.test.mjs'];
export function editorFiles(names) {
  const excluded = new Set(excludedRuntimeTests);
  const discovered = names.filter(name => name.endsWith('.test.mjs') && !excluded.has(name));
  return [...new Set([...requiredNames, ...discovered])].sort().map(name => `tests/runtime/${name}`);
}

const summaryKeys = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

// Node's TAP reporter distinguishes passing, failing, skipped and TODO tests.
export function readSummary(output) {
  const summary = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/.exec(line);
    if (match) summary[match[1]] = Number(match[2]);
  }
  return summaryKeys.every(key => Number.isSafeInteger(summary[key])) ? summary : null;
}

export function gateStatus(summary, childStatus) {
  if (childStatus !== 0 || !summary || !summaryKeys.every(key => Number.isSafeInteger(summary[key]) && summary[key] >= 0)) return 1;
  const counted = summary.pass + summary.fail + summary.cancelled + summary.skipped + summary.todo;
  if (summary.tests === 0 || counted !== summary.tests || summary.fail || summary.cancelled) return 1;
  if (summary.skipped || summary.todo) return 2;
  return 0;
}

async function main() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const require = createRequire(import.meta.url);
  let compiler;
  try {
    compiler = require.resolve('typescript/bin/tsc');
  } catch {
    console.error('TypeScript is missing. Install the dependencies from package-lock.json first.');
    return 1;
  }

  console.log('Building the core packages (equivalent to npm run build:core)...');
  const build = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.build.json'], {cwd: root, stdio: 'inherit'});
  if (build.error || build.status !== 0) {
    console.error('Core build failed.', build.error?.message ?? '');
    return 1;
  }

  const testFiles = editorFiles(readdirSync(new URL('../tests/runtime/', import.meta.url)));
  console.log(`Excluded from this gate: ${excludedRuntimeTests.join(', ')} (run separately with test:performance).`);
  console.log(`Running ${testFiles.length} editor runtime test files...`);
  // Archive tests require fresh evidence directories and use exclusive file creation,
  // so the gate owns isolated temp directories instead of developer environment state.
  const evidenceRoot = mkdtempSync(join(tmpdir(), 'mailuo-editor-evidence-'));
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', ...testFiles], {
    cwd: root,
    env: {
      ...process.env,
      MAILUO_ARCHIVE_FIX_EVIDENCE: join(evidenceRoot, 'archive-entry-metadata'),
      MAILUO_ARCHIVE_EVIDENCE: join(evidenceRoot, 'archive-limits'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  child.stdout.setEncoding('utf8');
  let output = '';
  child.stdout.on('data', chunk => {
    process.stdout.write(chunk);
    output += chunk;
  });
  const status = await new Promise((resolveStatus, reject) => {
    child.once('error', reject);
    child.once('close', code => resolveStatus(code));
  });
  const summary = readSummary(output);
  const result = gateStatus(summary, status);
  if (!summary) console.error('The test runner did not produce a complete TAP summary.');
  else console.log(`Editor gate: ${summary.pass} passed, ${summary.fail} failed, ${summary.cancelled} cancelled, ${summary.skipped} skipped, ${summary.todo} TODO.`);
  if (result === 2) console.error('Editor gate incomplete: skipped and TODO tests are not passes.');
  else if (result === 1) console.error('Editor gate failed.');
  if (result === 0) rmSync(evidenceRoot, {recursive: true, force: true});
  else console.error(`Archive evidence retained at ${evidenceRoot}`);
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
