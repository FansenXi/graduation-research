import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `export {
      READING_CONTEXT_LABEL_MIN_WEIGHT, READING_CONTEXT_LABEL_WEIGHT, READING_CONTEXT_OPACITY,
      READING_TARGET_LABEL_WEIGHT, READING_TARGET_OPACITY, readingLinkCapacity, readingLinkSegments,
      readingOpacity,readingTrailSegments,readingRings,
    } from './apps/web-react/src/spatial/scene/reading-links.ts';
    export {attentionFor} from './apps/web-react/src/spatial/attention.ts';`,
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

const frame = (position, {visible = true, opacity = 1, weight = 1} = {}) => ({
  position,
  anchorPosition: [position[0] + 40, position[1] + 40, position[2] - 5],
  weight,
  opacity,
  emphasis: 0,
  visible,
});

const context = (subjectRenderId, targetRenderIds, layerId = 'research') => ({
  layerId,
  subjectRenderId,
  targetRenderIds: new Set(targetRenderIds),
});

test('reading links join the live per-frame world positions of the concrete displays', () => {
  const subjectPosition = [-5.5, 5.5, 0.2];
  const firstTarget = [-4.5, 4.5, 0.2];
  const secondTarget = [-8.25, 3.5, 6.75];
  const frames = new Map([
    ['subject', frame(subjectPosition)],
    ['target-a', frame(firstTarget)],
    ['target-b', frame(secondTarget)],
  ]);
  const segments = mod.readingLinkSegments(frames, context('subject', ['target-a', 'target-b']));
  assert.equal(segments.length, 2);
  assert.deepEqual(segments.map(segment => [segment.fromRenderId, segment.toRenderId]), [
    ['subject', 'target-a'],
    ['subject', 'target-b'],
  ]);
  // Endpoints are the real frame arrays (animation included), never the static anchor or projection.
  assert.equal(segments[0].from, frames.get('subject').position);
  assert.equal(segments[0].to, frames.get('target-a').position);
  assert.deepEqual(segments[0].from, subjectPosition);
  assert.deepEqual(segments[0].to, firstTarget);
  assert.deepEqual(segments[1].to, secondTarget);
});

test('links skip missing, hidden or coincident displays instead of inventing an endpoint', () => {
  const subjectPosition = [1, 2, 3];
  const frames = new Map([
    ['subject', frame(subjectPosition)],
    ['hidden', frame([9, 9, 9], {visible: false, opacity: 0})],
    ['coincident', frame([1, 2, 3])],
    ['ok', frame([4, 5, 6])],
  ]);
  const segments = mod.readingLinkSegments(frames, context('subject', ['hidden', 'coincident', 'missing', 'ok']));
  assert.deepEqual(segments.map(segment => segment.toRenderId), ['ok']);
});

test('no subject or no context draws nothing', () => {
  const frames = new Map([['subject', frame([0, 0, 0])], ['target', frame([1, 1, 1])]]);
  assert.deepEqual(mod.readingLinkSegments(frames, undefined), []);
  assert.deepEqual(mod.readingLinkSegments(frames, context(undefined, ['target'])), []);
  assert.deepEqual(mod.readingLinkSegments(frames, context('missing-subject', ['target'])), []);
  assert.deepEqual(mod.readingLinkSegments(frames, context('subject', [])), []);
  assert.deepEqual(mod.readingLinkSegments(new Map([['target', frame([1, 1, 1])]]), context('subject', ['target'])), []);
});

test('buffer capacity follows the real direct-target count with no fixed link cap', () => {
  assert.equal(mod.readingLinkCapacity(undefined), 1, 'one vertex room even without a context');
  assert.equal(mod.readingLinkCapacity(context('subject', [])), 1);
  assert.equal(mod.readingLinkCapacity(context('subject', ['a', 'b', 'c'])), 3);
  const many = Array.from({length: 80}, (_, index) => `target-${index}`);
  assert.equal(mod.readingLinkCapacity(context('subject', many)), 80, 'grows past the old 64 cap');
  // Every correspondence is a real segment; nothing is truncated to 64 before upload.
  const frames = new Map([['subject', frame([0, 0, 0])],
    ...many.map((id, index) => [id, frame([index + 1, 0, 0])])]);
  assert.equal(mod.readingLinkSegments(frames, context('subject', many)).length, 80);
});

test('opacity: current layer untouched, direct targets capped below it, other layers receded', () => {
  const reading = context('subject', ['target']);
  assert.equal(mod.readingOpacity(0.9, {renderId: 'current', layerId: 'research'}, reading), 0.9);
  assert.equal(mod.readingOpacity(1, {renderId: 'target', layerId: 'overview'}, reading), mod.READING_TARGET_OPACITY);
  assert.equal(mod.readingOpacity(1, {renderId: 'subject', layerId: 'overview'}, reading), mod.READING_TARGET_OPACITY);
  assert.equal(mod.readingOpacity(1, {renderId: 'unrelated', layerId: 'overview'}, reading), mod.READING_CONTEXT_OPACITY);
  assert.equal(mod.readingOpacity(0.05, {renderId: 'unrelated', layerId: 'overview'}, reading), 0.05);
  // Without a reading context nothing is dimmed, so ordinary browsing keeps its own weights.
  assert.equal(mod.readingOpacity(0.62, {renderId: 'unrelated', layerId: 'overview'}, undefined), 0.62);
  // Out-of-range input is clamped, and a target layer never brightens the current layer.
  assert.equal(mod.readingOpacity(1.4, {renderId: 'current', layerId: 'research'}, reading), 1);
  assert.equal(mod.readingOpacity(-1, {renderId: 'current', layerId: 'research'}, reading), 0);
});

test('direct targets keep their live frame opacity and never brighten to the subject', () => {
  const reading = context('subject', ['target']);
  const subject = mod.readingOpacity(1, {renderId: 'subject', layerId: 'research'}, reading);
  const target = mod.readingOpacity(1, {renderId: 'target', layerId: 'overview'}, reading);
  assert.equal(subject, 1, 'current layer keeps full frame opacity');
  assert.ok(target < subject, `direct target ${target} stays dimmer than subject ${subject}`);
  // A target still fading in keeps its own raw opacity instead of being raised to the cap.
  assert.equal(mod.readingOpacity(0.4, {renderId: 'target', layerId: 'overview'}, reading), 0.4);
  assert.equal(mod.readingOpacity(0.15, {renderId: 'target', layerId: 'overview'}, reading), 0.15);
  assert.equal(mod.readingOpacity(0, {renderId: 'target', layerId: 'overview'}, reading), 0);
});

test('reading opacity bands match the agreed legibility ranges', () => {
  assert.ok(mod.READING_TARGET_OPACITY >= 0.65 && mod.READING_TARGET_OPACITY <= 0.8, 'targets 0.65-0.8');
  assert.ok(mod.READING_TARGET_OPACITY < 1, 'targets stay distinguishable from the current layer');
  assert.ok(mod.READING_CONTEXT_OPACITY >= 0.18 && mod.READING_CONTEXT_OPACITY <= 0.28, 'context 0.18-0.28');
  assert.ok(mod.READING_CONTEXT_LABEL_WEIGHT > mod.READING_CONTEXT_LABEL_MIN_WEIGHT);
  assert.ok(mod.READING_TARGET_LABEL_WEIGHT > mod.READING_CONTEXT_LABEL_WEIGHT, 'target names stay readable');
});

test('a walk through publication and Halley retains gravity without adding a clickable shortcut',()=>{
  const ids=['gravity','printing','halley','comet','edition','letter'];
  const frames=new Map(ids.map((id,i)=>[id,frame([i,0,0])]));
  const ctx={...context('halley',['printing','comet','edition','letter']),scope:'pyramid',
    trailRenderIds:['gravity','printing'],previousRenderId:'printing',nextRenderId:'edition',
    relatedRenderIds:new Set(['edition','letter','outside'])};
  const direct=mod.readingLinkSegments(frames,ctx),trail=mod.readingTrailSegments(frames,ctx);
  assert.deepEqual(direct.map(s=>s.toRenderId),['printing','comet','edition','letter']);
  assert.deepEqual(trail.map(s=>[s.fromRenderId,s.toRenderId]),[['gravity','printing']]);
  assert.equal(trail[0].from,frames.get('gravity').position);
  assert.equal(trail[0].to,frames.get('printing').position);
  assert.ok(mod.readingLinkCapacity(ctx)>=direct.length+trail.length);
  assert.equal(mod.attentionFor('gravity',ctx),'route');
  const rings=mod.readingRings(ctx);
  assert.deepEqual(ids.map(id=>rings.get(id)),['trail','previous','subject',undefined,'destination','related']);
  assert.equal(rings.has('outside'),false);
});

test('hidden breadcrumbs never connect their neighbours, and an unrelated jump leaves no visual trail',()=>{
  const frames=new Map(['discovery','experiment','person','work'].map((id,i)=>[id,frame([i,1,0])]));
  const ctx={...context('work',['person']),scope:'pyramid',
    trailRenderIds:['discovery','experiment','person'],previousRenderId:'person'};
  assert.equal(mod.readingTrailSegments(frames,ctx).length,2);
  frames.get('experiment').visible=false;
  assert.deepEqual(mod.readingTrailSegments(frames,ctx),[]);
  frames.get('experiment').visible=true;
  const jumped=context('work',['person']);
  assert.deepEqual(mod.readingTrailSegments(frames,jumped),[]);
  assert.equal(mod.attentionFor('discovery',jumped),'context');
  assert.deepEqual([...mod.readingRings(jumped)],[['work','subject']]);
});
