import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {bundles, macro} from '../domain-packs/history-seed/corpus.mjs';

const root = resolve(import.meta.dirname, '..');
const base = join(root, 'domain-packs/history-of-science');
const destinations = ['domain-packs/history-seed', 'apps/web-react/public/packs/history-seed'];
const outputs = new Map();
const json = data => JSON.stringify(data, null, 2) + '\n';
const load = file => JSON.parse(readFileSync(join(base, file), 'utf8'));
const manifest = load('manifest.json');
const index = load(manifest.indexes.recordId);
const schema = load(manifest.schemas[0]);
const view = load(manifest.views[0]);
// Research contexts are maintained separately from the generated seed corpus.
// Preserve their manifest entries and projection when regenerating the pack.
const seedManifest=JSON.parse(readFileSync(join(root,'domain-packs/history-seed/manifest.json'),'utf8'));
const seedView=JSON.parse(readFileSync(join(root,'domain-packs/history-seed',manifest.views[0]),'utf8'));
if(seedManifest.contexts!==undefined)manifest.contexts=structuredClone(seedManifest.contexts);
if(seedView.contextProjection!==undefined)view.contextProjection=structuredClone(seedView.contextProjection);
// The seed corpus has its own existing overview policy. Keep base-pack additions
// such as archival lineages and expansion rules out of this generated pack.
delete manifest.organization;
delete schema.presentation;
delete view.presentation;
delete view.connectionExpansions;
view.note = "Positions and zoom rules are view-only data. The research level opens the micro layer of the focused object's domain (detailScopeField); portalLinks list cross-domain drill-down entry points. Spatial layers, cross-scale anchors and visual rules are navigation/rendering policy, not historical claims.";
Object.assign(view.spatial.layers.find(layer => layer.id === 'meso'), {depth: -5.5, localScale: .7});
Object.assign(view.spatial.layers.find(layer => layer.id === 'research'), {depth: -11, localScale: .46});
const records = new Map();
const relations = [];
for (const {path, kind} of manifest.files) {
  const content = readFileSync(join(base, path), 'utf8');
  outputs.set(path, content);
  for (const line of content.trim().split('\n')) {
    const row = JSON.parse(line);
    if (kind === 'record') records.set(row.id, row);
    if (kind === 'relation') relations.push(row);
  }
}

const files = [...manifest.files];
function shard(path, kind, rows) {
  const payload = rows.map(row => JSON.stringify(row) + '\n').join('');
  outputs.set(path, payload);
  files.push({path, kind, count: rows.length, sha256: createHash('sha256').update(payload).digest('hex')});
  if (kind === 'record') {
    for (const row of rows) {
      if (records.has(row.id)) throw Error('Duplicate record: ' + row.id);
      records.set(row.id, row);
      index[row.id] = {file: path, typeId: row.typeId};
    }
  }
  if (kind === 'relation') relations.push(...rows);
}
function record(id, name, date, type, domain, tier) {
  return {id, typeId: 'history.' + type, schemaVersion: 1,
    fields: {name, date_hint: date, domain, tier, review: 'candidate'}};
}
function relation(id, from, to, type, status, description, sourceIds, layer = 'micro') {
  return {id, typeId: 'history.rel.' + type, schemaVersion: 2,
    roles: {source: [from], target: [to]}, fields: {description, layer, status, source_ids: sourceIds}};
}
schema.recordTypes.push({...schema.recordTypes.find(t => t.id === 'history.research_practice'), id: 'history.research_problem', label: '研究问题'});
shard('data/records/seed-macro.jsonl', 'record', macro.map(([id, name, date, domain]) => record(id, name, date, 'knowledge_topic', domain, 'macro')));
shard('data/relations/seed-macro.jsonl', 'relation', macro.map(([id,,,, neighbor]) =>
  relation('seed:macro:' + id, neighbor, id, 'context', 'inference', '公共骨架主题关联，供跨尺度导航测试。', [], 'macro')));
const sources = [];
const researchBundles = [];
const anchors = view.crossScaleAnchors;
for (const bundle of bundles) {
  const {id, label, rows, entry} = bundle;
  const path = bundle.path.split(' ');
  const directory = 'bundles/' + id;
  const source = 'seed:source:' + id;
  sources.push({id: source, title: label + ' · 参考资料', url: bundle.url, evidence_level: 'bibliography',
    note: '工程语料的参考线索。具体引文位置与历史主张仍需核查。'});
  sources.push(...(bundle.sources ?? []));
  shard(directory + '/records.jsonl', 'record', rows.map(([key, name, date, type]) => record(key, name, date, type, id, 'micro')));
  const connections = path.slice(1).map((target, i) => [path[i], target, 'context', 'inference', '探索路线中的相邻步骤，供工程测试。']);
  connections.push(...(bundle.links ?? []));
  shard(directory + '/relations.jsonl', 'relation', connections.map(([from, to, type, status, description, sourceIds], i) =>
    relation('seed:' + id + ':' + (i + 1), from, to, type, status, description, sourceIds ?? (status === 'inference' ? [] : [source]))));
  const members = [...new Set([...rows.map(row => row[0]), ...path, ...(bundle.members?.split(' ') ?? []),
    ...connections.flatMap(([from, to]) => [from, to])])];
  for (const [recordId,,, ,ward] of rows) {
    for (const [rank, macroRecordId] of ward.split(' ').entries()) {
      anchors.push({recordId, macroRecordId, weight: [1, .9, .84][rank], mappingType: 'theme', basis: 'view:' + id});
    }
  }
  researchBundles.push({id, label, macroIds: entry, memberIds: members, path});
  outputs.set(directory + '/bundle.json', json(researchBundles.at(-1)));
}
shard('data/sources/seed-bibliography.jsonl', 'source', sources);
for (const {roles} of relations) for (const id of Object.values(roles).flat()) {
  if (!records.has(id)) throw Error('Unknown relation endpoint: ' + id);
}
for (const {macroRecordId} of anchors) {
  if (records.get(macroRecordId)?.fields.tier !== 'macro') throw Error('Unknown macro anchor: ' + macroRecordId);
}

// Generate view coordinates from time, topic, shared anchors, type and relation neighborhoods.
// Preserve the established public backbone positions. New records never store coordinates.
const neighbors = new Map();
for (const relation of relations) {
  const ids = [...new Set(Object.values(relation.roles).flat())];
  for (const id of ids) {
    const adjacent = neighbors.get(id) ?? new Set();
    for (const other of ids) if (other !== id) adjacent.add(other);
    neighbors.set(id, adjacent);
  }
}
const anchorMap = Map.groupBy(anchors, anchor => anchor.recordId);
const years = id => Number(records.get(id)?.fields.date_hint ?? 1600);
const types = [...new Set([...records.values()].map(r => r.typeId))].sort();
const occupied = new Set(Object.values(view.positions).map(p => Math.round(p.x / 36) + '/' + Math.round(p.y / 36)));
for (const [id, row] of records) {
  if (view.positions[id]) continue;
  const adjacent = [...(neighbors.get(id) ?? [])];
  const adjacentYears = adjacent.map(years).sort((a,b) => a-b);
  const contextualYear = adjacentYears[Math.floor(adjacentYears.length / 2)] ?? years(id);
  const typeBand = types.indexOf(row.typeId);
  const anchorId = anchorMap.get(id)?.[0]?.macroRecordId ?? macro.find(m => m[0] === id)?.[4];
  const anchor = view.positions[anchorId] ?? {x: 1500, y: 510};
  const x = row.fields.tier === 'macro' ? anchor.x + 70 : 1940 + 140 * Math.asinh((.82 * years(id) + .18 * contextualYear - 1600) / 30);
  const y = row.fields.tier === 'macro' ? anchor.y + 100 : 800 + typeBand * 47;
  let slot = Math.round(y / 36);
  const column = Math.round(x / 36);
  while (occupied.has(column + '/' + slot)) slot++;
  occupied.add(column + '/' + slot);
  view.positions[id] = {x: column * 36, y: slot * 36};
}
const archiveGroup = {id:'archival-optics', label:'17 世纪望远镜档案', macroIds:['telescope','lens','galobs'],
  memberIds:view.spatial.groups.flatMap(group => group.memberIds)};
view.id = 'history-seed-atlas';
view.spatial.layers.find(layer => layer.semanticLevel === 'research').strata[1].types.push('history.research_problem');
view.spatial.groups = [...researchBundles, archiveGroup].map(({path, ...group}) => group);
view.semanticProjection.detailBundles = view.spatial.groups;
view.semanticProjection.portalLinks = {};
for (const {macroIds, memberIds} of view.spatial.groups) {
  const primary = macroIds[0];
  (view.semanticProjection.portalLinks[primary] ??= []).push(...memberIds.filter(id => records.get(id)?.fields.tier === 'micro'));
}
outputs.set(manifest.schemas[0], json(schema));
outputs.set(manifest.indexes.recordId, json(index));
outputs.set(manifest.views[0], json(view));
outputs.set('manifest.json', json({...manifest, id:'history-seed', version:'0.1.0', files}));
for (const destination of destinations) {
  for (const [path, contents] of outputs) {
    const file = join(root, destination, path);
    if (process.argv.includes('--check')) {
      if (readFileSync(file, 'utf8') !== contents) throw Error('Regenerate ' + file);
    } else {
      mkdirSync(resolve(file, '..'), {recursive:true});
      writeFileSync(file, contents);
    }
  }
}
console.log({records: records.size, relations: relations.length, newSources: sources.length, bundles: bundles.length});
