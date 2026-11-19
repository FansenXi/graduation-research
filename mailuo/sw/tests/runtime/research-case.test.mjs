import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildReadingProjection, readRecordIds, validateCase} from '../../tools/research-case.mjs';

const data = JSON.parse(readFileSync(new URL('../../research-cases/timekeeping/alcmaer-longitude.json', import.meta.url), 'utf8'));
const records = readRecordIds(fileURLToPath(new URL('../../domain-packs/history-seed/data/records/', import.meta.url)));
validateCase(data, records);
const projection = buildReadingProjection(data);
assert.deepEqual(projection.questions.map(question => question.anchor.recordId), ['navigation', 'newton']);
assert.deepEqual(projection.steps.map(step => step.origin), ['historical', 'historical', 'historical', 'historiography']);
assert.deepEqual(projection.steps[0].outputs, []);
assert.deepEqual(projection.transfers.find(transfer =>
  transfer.producerId === 'act-logging' && transfer.consumerId === 'act-reconstruct').objectIds,
['obj-clock-log', 'obj-navigation-log']);
assert.deepEqual(projection.comparison.results.map(result => result.rows.map(row => [row.method.id, row.errorArcminutesEast])), [
  [['obj-rotation', 17], ['obj-newton', 59], ['obj-richer', 95], ['obj-varin', 295]],
  [['obj-newton', 17], ['obj-rotation', -25], ['obj-richer', 53], ['obj-varin', 253]],
]);

const missingSource = structuredClone(data);
missingSource.evidence[0].sourceId = 'src-unknown';
assert.throws(() => validateCase(missingSource, records), /src-unknown/);
const unavailableOutput = structuredClone(data);
unavailableOutput.activities[0].outputs.push('obj-missing');
assert.throws(() => validateCase(unavailableOutput, records), /产出与缺失/);
const wrongAttribution = structuredClone(data);
wrongAttribution.claims[2].kind = 'contemporary';
assert.throws(() => validateCase(wrongAttribution, records), /归属和活动层次冲突/);
const invalidAnchor = structuredClone(data);
invalidAnchor.questions[1].anchor.recordId = 'missing-macro';
assert.throws(() => validateCase(invalidAnchor, records), /missing-macro/);
console.log('PASS case schema, source links, shared material paths, and both published sets of endpoint offsets');
