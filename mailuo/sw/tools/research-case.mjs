import {readFileSync, readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const schema = JSON.parse(readFileSync(new URL('../research-cases/timekeeping/research-case.schema.json', import.meta.url), 'utf8'));
const defaultCase = new URL('../research-cases/timekeeping/alcmaer-longitude.json', import.meta.url);
const defaultRecords = fileURLToPath(new URL('../domain-packs/history-seed/data/records/', import.meta.url));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Validate the JSON Schema keywords used by the pilot without a separate runtime dependency.
function checkShape(value, rule, path = '$') {
  if (rule.$ref) checkShape(value, schema.$defs[rule.$ref.split('/').at(-1)], path);
  if (rule.enum) check(rule.enum.includes(value), path + ' 的值不在分类中');
  if ('const' in rule) check(value === rule.const, path + ' 的值与契约不符');
  if (rule.type === 'string') check(typeof value === 'string' && value.trim().length >= rule.minLength, path + ' 需要非空文字');
  if (rule.type === 'integer') check(Number.isSafeInteger(value), path + ' 需要整数');
  if (rule.type === 'array' || rule.minItems) {
    check(Array.isArray(value) && value.length >= (rule.minItems ?? 0), path + ' 的条目数不足');
    if (rule.items) value.forEach((item, index) => checkShape(item, rule.items, path + '[' + index + ']'));
  }
  if (rule.type !== 'object') return;
  check(value && typeof value === 'object' && !Array.isArray(value), path + ' 需要对象');
  for (const key of rule.required) check(Object.hasOwn(value, key), path + ' 缺少 ' + key);
  for (const [key, item] of Object.entries(value)) {
    check(Object.hasOwn(rule.properties, key), path + ' 存在未声明字段 ' + key);
    checkShape(item, rule.properties[key], path + '.' + key);
  }
}

function index(items) {
  return new Map(items.map(item => [item.id, item]));
}

function requireReferences(ids, targets, owner) {
  check(new Set(ids).size === ids.length, owner + ' 有重复引用');
  for (const id of ids) check(targets.has(id), owner + ' 引用不存在的对象 ' + id);
}

export function validateCase(data, recordIds) {
  checkShape(data, schema);
  const entries = [data.questions, data.sources, data.objects, data.activities, data.claims, data.evidence].flat();
  check(index(entries).size === entries.length, '案例 ID 重复');
  const objects = index(data.objects);
  const activities = index(data.activities);
  const claims = index(data.claims);
  const sources = index(data.sources);
  const evidence = index(data.evidence);
  const questionIds = index(data.questions);
  const methods = index(data.objects.filter(object => object.kind === 'method'));
  const participants = index(data.objects.filter(object => ['person', 'group'].includes(object.kind)));
  for (const question of data.questions) {
    if (question.anchor) requireReferences([question.anchor.recordId], recordIds, question.id);
  }
  for (const object of data.objects) {
    if (object.recordId) requireReferences([object.recordId], recordIds, object.id);
  }
  for (const source of data.sources) {
    check(['http:', 'https:'].includes(URL.parse(source.url)?.protocol), source.id + ' 需要有效的原文地址');
  }
  for (const activity of data.activities) {
    requireReferences(activity.questionIds, questionIds, activity.id + ' 的问题');
    requireReferences(activity.participants.map(person => person.id), participants, activity.id + ' 的参与者');
    requireReferences(activity.inputs, objects, activity.id + ' 的输入');
    requireReferences(activity.methods, methods, activity.id + ' 的方法');
    requireReferences(activity.outputs, objects, activity.id + ' 的产出');
    requireReferences(activity.gaps.map(gap => gap.objectId), objects, activity.id + ' 的缺失材料');
    check(activity.status !== 'result-unavailable' || activity.gaps.length > 0, activity.id + ' 缺少结果不可得的说明');
    check(activity.gaps.every(gap => !activity.outputs.includes(gap.objectId)), activity.id + ' 的同一材料同时被标为产出与缺失');
  }
  for (const claim of data.claims) {
    requireReferences([claim.authorId], participants, claim.id + ' 的主张人');
    const activity = activities.get(claim.activityId);
    check(activity, claim.id + ' 缺少对应活动 ' + claim.activityId);
    const layer = claim.kind === 'contemporary' ? 'historical' : 'historiography';
    check(activity.origin === layer, claim.id + ' 的主张归属和活动层次冲突');
  }
  const targets = index([...data.activities, ...data.claims]);
  const citedTargets = new Set();
  for (const item of data.evidence) {
    requireReferences([item.targetId], targets, item.id + ' 所指的活动或主张');
    requireReferences([item.sourceId], sources, item.id + ' 的出处');
    citedTargets.add(item.targetId);
  }
  for (const id of targets.keys()) check(citedTargets.has(id), id + ' 缺少带定位的材料');
  requireReferences(data.readingOrder, activities, '活动阅读顺序');
  check(data.readingOrder.length === activities.size, '活动阅读顺序遗漏活动');

  if (!data.comparison) return;
  const comparison = data.comparison;
  const activity = activities.get(comparison.activityId);
  const citation = evidence.get(comparison.evidenceId);
  check(activity?.kind === 'comparison', '数值对照需要对应的比较活动');
  check(citation && (citation.targetId === activity.id || claims.get(citation.targetId)?.activityId === activity.id),
    '数值对照需要来自该比较活动或其主张的证据');
  requireReferences(comparison.baselines.map(item => item.objectId), new Set(activity.inputs), '比较基准');
  requireReferences(comparison.estimates.map(item => item.methodId), new Set(activity.methods), '比较方案');
}

export function buildReadingProjection(data) {
  const objects = index(data.objects);
  const activities = index(data.activities);
  const sources = index(data.sources);
  const comparison = data.comparison;
  const cite = item => ({...item, source: sources.get(item.sourceId)});
  const orderedActivities = data.readingOrder.map(id => activities.get(id));
  const transfers = orderedActivities.flatMap(producer =>
    orderedActivities.filter(consumer => consumer.id !== producer.id).flatMap(consumer => {
      const objectIds = producer.outputs.filter(id => consumer.inputs.includes(id));
      return objectIds.length ? [{producerId: producer.id, consumerId: consumer.id, objectIds}] : [];
    }));

  return {
    title: data.title,
    scope: data.scope,
    questions: data.questions.map(question => ({
      ...question,
      activityIds: data.readingOrder.filter(id => activities.get(id).questionIds.includes(question.id)),
    })),
    // Activities reference shared objects in this table. View code can use these IDs for stable positions.
    objects: data.objects,
    transfers,
    steps: orderedActivities.map(activity => {
      return {
        ...activity,
        evidence: data.evidence.filter(item => item.targetId === activity.id).map(cite),
        claims: data.claims.filter(claim => claim.activityId === activity.id).map(claim => ({
          ...claim,
          evidence: data.evidence.filter(item => item.targetId === claim.id).map(cite),
        })),
      };
    }),
    comparison: comparison && {
      ...comparison,
      evidence: cite(data.evidence.find(item => item.id === comparison.evidenceId)),
      results: comparison.baselines.map(baseline => ({
        baseline: objects.get(baseline.objectId),
        arcminutes: baseline.arcminutes,
        rows: comparison.estimates.map(estimate => ({
          method: objects.get(estimate.methodId),
          // Westward longitudes use positive magnitudes, so a smaller estimate lies to the east.
          errorArcminutesEast: baseline.arcminutes - estimate.arcminutes,
        })).sort((first, second) => Math.abs(first.errorArcminutesEast) - Math.abs(second.errorArcminutesEast)),
      })),
    },
  };
}

const originNames = {historical: '历史活动', historiography: '后世研究'};
const statusNames = {documented: '有记载', planned: '计划', 'result-unavailable': '结果不可得'};
const evidenceRoles = {documents: '记载', supports: '支持', contradicts: '反证', limits: '说明限度'};

export function renderReadingMarkdown(projection) {
  const objects = index(projection.objects);
  const name = id => objects.get(id).label;
  const cite = item => '- ' + evidenceRoles[item.role] + '。' + item.note
    + ' [' + item.locator + '](' + item.source.url + ')';
  const lines = ['# ' + projection.title, '', projection.scope, '', '## 研究问题', ''];
  for (const question of projection.questions) {
    lines.push('- ' + question.text);
    if (question.anchor) lines.push('  公共骨架入口 **' + question.anchor.recordId + '**。' + question.anchor.reason);
  }
  for (const step of projection.steps) {
    lines.push('', '## ' + step.label, '', originNames[step.origin] + ' · ' + step.date + ' · ' + statusNames[step.status], '');
    for (const person of step.participants) lines.push('- ' + name(person.id) + ' · ' + person.role);
    for (const [label, ids] of [['输入', step.inputs], ['方法', step.methods], ['产出', step.outputs]]) {
      if (ids.length) lines.push('- **' + label + '**　' + ids.map(name).join('、'));
    }
    for (const gap of step.gaps) lines.push('- **缺失材料**　' + name(gap.objectId) + '。' + gap.note);
    lines.push(...step.evidence.map(cite));
    for (const claim of step.claims) {
      lines.push('', '**' + name(claim.authorId) + '**。' + claim.statement, '');
      for (const condition of claim.conditions) lines.push('- ' + condition);
      lines.push(...claim.evidence.map(cite));
    }
  }
  if (projection.transfers.length) {
    const steps = index(projection.steps);
    lines.push('', '## 沿共享材料追踪', '');
    for (const transfer of projection.transfers) {
      lines.push('- ' + steps.get(transfer.producerId).label + ' → ' + transfer.objectIds.map(name).join('、')
        + ' → ' + steps.get(transfer.consumerId).label);
    }
  }
  if (projection.comparison) {
    const comparison = projection.comparison;
    lines.push('', '## 更换经度基准', '', comparison.measurement + '。' + comparison.note, '');
    for (const result of comparison.results) {
      lines.push('### ' + result.baseline.label, '', '| 修正方案 | 终点偏差（角分） |', '| --- | ---: |');
      for (const row of result.rows) {
        const offset = row.errorArcminutesEast;
        lines.push('| ' + row.method.label + ' | ' + (offset === 0 ? '0' : (offset > 0 ? '东偏 ' : '西偏 ') + Math.abs(offset)) + ' |');
      }
      lines.push('');
    }
    lines.push(cite(comparison.evidence));
  }
  return lines.join('\n') + '\n';
}

export function readRecordIds(directory) {
  const entries = readdirSync(directory, {recursive: true}).filter(file => file.endsWith('.jsonl'));
  return new Set(entries.flatMap(file => readFileSync(resolve(directory, file), 'utf8')
    .split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line).id)));
}

function main() {
  const [casePath, recordsPath] = process.argv.slice(2).filter(argument => !argument.startsWith('--'));
  const data = JSON.parse(readFileSync(casePath ?? defaultCase, 'utf8'));
  validateCase(data, readRecordIds(recordsPath ?? defaultRecords));
  const projection = buildReadingProjection(data);
  console.log(process.argv.includes('--json') ? JSON.stringify(projection, null, 2) : renderReadingMarkdown(projection));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
