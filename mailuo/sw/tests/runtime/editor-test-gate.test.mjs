import test from 'node:test';
import assert from 'node:assert/strict';
import {editorFiles, gateStatus, readSummary} from '../../tools/test-editor.mjs';

test('editor subsystem tests are discovered while baseline files remain required', () => {
  const files = editorFiles(['canvas-selection.test.mjs', 'canvas-selection-resolution.test.mjs',
    'layer-input-mode.test.mjs', 'node-delete-linked.test.mjs', 'cross-layer-relation-candidates.test.mjs',
    'authored-layer-depths.test.mjs', 'named-snapshot-cli.test.mjs', 'mlproj.test.mjs',
    'mlproj-project-file.test.mjs', 'project-file.test.mjs', 'project-files-save.test.mjs',
    'project-session.test.mjs', 'move-evidence-preview.test.mjs', 'authoring-layer-focus.test.mjs',
    'authoring-layer-list.test.mjs', 'project-writeback.test.mjs', 'unfamiliar-feature.test.mjs',
    'performance.test.mjs', 'helper.mjs']);
  assert.ok(files.includes('tests/runtime/node-display-move.test.mjs'));
  for (const name of ['canvas-selection-resolution', 'layer-input-mode', 'node-delete-linked',
    'cross-layer-relation-candidates', 'authored-layer-depths', 'named-snapshot-cli',
    'mlproj', 'mlproj-project-file', 'project-file', 'project-files-save']) {
    assert.ok(files.includes(`tests/runtime/${name}.test.mjs`), name);
  }
  assert.equal(files.filter(name => name.endsWith('/canvas-selection.test.mjs')).length, 1);
  assert.ok(files.includes('tests/runtime/project-session.test.mjs'));
  assert.ok(files.includes('tests/runtime/move-evidence-preview.test.mjs'));
  assert.ok(files.includes('tests/runtime/authoring-layer-focus.test.mjs'));
  assert.ok(files.includes('tests/runtime/authoring-layer-list.test.mjs'));
  assert.ok(files.includes('tests/runtime/project-writeback.test.mjs'));
  assert.ok(files.includes('tests/runtime/unfamiliar-feature.test.mjs'));
  assert.ok(!files.includes('tests/runtime/performance.test.mjs'));
  assert.ok(!files.includes('tests/runtime/helper.mjs'));
});

test('a complete passing TAP summary passes the editor gate', () => {
  const summary = readSummary('# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n');
  assert.equal(gateStatus(summary, 0), 0);
});

test('TODO and skipped tests leave the editor gate incomplete', () => {
  for (const key of ['todo', 'skipped']) {
    const summary = {tests: 3, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0, [key]: 1};
    assert.equal(gateStatus(summary, 0), 2);
  }
});

test('failed or cancelled tests, missing summaries and child errors fail the editor gate', () => {
  const clean = {tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0};
  assert.equal(gateStatus({...clean, fail: 1}, 1), 1);
  assert.equal(gateStatus({...clean, cancelled: 1}, 0), 1);
  assert.equal(gateStatus({...clean, tests: 0}, 0), 1);
  assert.equal(gateStatus({...clean, pass: 2}, 0), 1);
  assert.equal(gateStatus(clean, null), 1);
  assert.equal(gateStatus(readSummary('# tests 3\n# pass 3\n'), 0), 1);
});
