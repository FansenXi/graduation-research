import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {extractNetwork,readPackRecords} from '../../tools/extract-research-network.mjs';

const data = JSON.parse(readFileSync(new URL('../../research-cases/timekeeping/pendulum-extraction-input.json',import.meta.url),'utf8'));
const pack = readPackRecords(fileURLToPath(new URL('../../domain-packs/history-seed/',import.meta.url)));
const output = extractNetwork(data,pack);
const record = label => output.records.find(item => item.label === label);
const relation = key => output.relations.find(item => item.id.endsWith(':' + key));
const reuseIds = output.records.filter(item => item.decision === 'reuse').map(item => item.id).sort();

assert.deepEqual(reuseIds,['coster','coster-fromanteel-contract','john-fromanteel','m:huygens']);
const log = record('德赫拉夫的返航钟表日志');
assert.deepEqual(log.mentions.map(item => item.passageId).sort(),
  ['paper-alternative-courses','paper-return-logs','report-clock-log']);
const collection = relation('voyage-clock-log');
const calculation = relation('report-correction');
const comparison = relation('paper-comparison');
assert.ok(output.bridges.some(bridge => bridge.producerId === collection.id
  && bridge.consumerId === comparison.id && bridge.sharedIds.includes(log.id)));
assert.deepEqual(calculation.roles.analyst,['m:huygens']);
const newtonMethod = record('以牛顿《原理》第一版为依据的钟速修正');
assert.ok(comparison.roles.method.includes(newtonMethod.id));
assert.ok(!calculation.roles.method.includes(newtonMethod.id));
assert.equal(comparison.origin,'historiography');
assert.ok(output.contextSuggestions.some(item => item.anchorId === 'newton'
  && item.subjectId === comparison.id && item.basis === 'editorial-navigation'));
assert.deepEqual(calculation.evidence.find(item => item.passageId === 'report-clock-log').roleAssertions.input,[log.id]);
assert.deepEqual(output.passages.find(item => item.id === 'paper-return-logs').dependsOn,['report-clock-log']);
assert.equal(relation('contract-work').modality,'obligation');
assert.deepEqual(relation('contract-work').roles.document,['coster-fromanteel-contract']);
assert.ok(output.relations.every(item => item.reviewStatus === 'candidate'));
assert.deepEqual(output.reviewQueue.map(item => item.modality),['unavailable','ambiguous']);
assert.ok(!relation('contract-transfer') && !relation('helder-measurement'));
assert.ok(!output.records.some(item => item.label === '拟取得的沿途秒摆长度'));

const noAgreementOnIdentity = structuredClone(data);
noAgreementOnIdentity.identifications = noAgreementOnIdentity.identifications.filter(item => item.kind !== 'dataset');
const withoutAlignment = extractNetwork(noAgreementOnIdentity,pack);
assert.equal(withoutAlignment.records.filter(item => item.label === '惠更斯报告的修正航迹').length,2);
assert.equal(withoutAlignment.bridges.length,output.bridges.length - 1);

const wrongIdentity = structuredClone(data);
wrongIdentity.identifications[0].recordId = 'huygens';
assert.throws(() => extractNetwork(wrongIdentity,pack),/既有记录类型不符/);

console.log('PASS 8 passages compiled to typed evidence, checked identities, reusable records, and separately queued uncertainties');
