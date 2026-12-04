import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `export {shouldPaintStructuralMarker} from './apps/web-react/src/spatial/scene/node-markers.ts';`,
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

test('relation hubs are routing points and no longer paint the structural box', () => {
  const nodes = [
    {renderId: 'relation-hub:base:c026', kind: 'aggregate'},
    {renderId: 'record:newton', kind: 'record'},
    {renderId: 'group:optics', kind: 'group'},
    {renderId: 'portal:newton', kind: 'portal'},
  ];
  assert.deepEqual(
    nodes.filter(node => mod.shouldPaintStructuralMarker(node)).map(node => node.renderId),
    ['group:optics', 'portal:newton'],
  );
});

test('record nodes stay in their own field and hubs keep a kind-only contract', () => {
  assert.equal(mod.shouldPaintStructuralMarker({renderId: 'record:a', kind: 'record'}), false);
  assert.equal(mod.shouldPaintStructuralMarker({renderId: 'relation-hub:r', kind: 'aggregate'}), false);
  // The predicate must not depend on coordinates: hubs keep their projected position for edges,
  // the virtual hit target and relation selection.
  assert.equal(mod.shouldPaintStructuralMarker({renderId: 'relation-hub:r', kind: 'aggregate', position: [1, 2, 3]}), false);
});
