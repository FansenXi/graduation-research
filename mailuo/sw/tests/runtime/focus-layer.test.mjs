import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `export {FOCUS_LAYER_DIM_WEIGHT, focusedLayerWeight, isHitFocusEligible} from './apps/web-react/src/spatial/focus-layer.ts';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

test('hidden layers stay hidden and unfocused views keep their weights', () => {
  assert.equal(mod.focusedLayerWeight('a', 'a', 0), 0);
  assert.equal(mod.focusedLayerWeight('b', 'a', 0), 0);
  assert.equal(mod.focusedLayerWeight('a', null, 0.55), 0.55);
});

test('the focused layer is full weight and visible siblings recede', () => {
  assert.equal(mod.focusedLayerWeight('a', 'a', 0.55), 1);
  assert.equal(mod.focusedLayerWeight('b', 'a', 1), mod.FOCUS_LAYER_DIM_WEIGHT);
});

test('hit eligibility follows the focus layer; background clarity never makes it clickable', () => {
  assert.equal(mod.isHitFocusEligible('a', 'a'), true);
  assert.equal(mod.isHitFocusEligible('b', 'a'), false);
  assert.equal(mod.isHitFocusEligible('b', null), true);
});
