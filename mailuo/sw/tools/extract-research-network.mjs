import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const inputPath = new URL('../research-cases/timekeeping/pendulum-extraction-input.json', import.meta.url);
const packPath = fileURLToPath(new URL('../domain-packs/history-seed/', import.meta.url));
const roleTypes = {
  recorded: {recorder:['person','group'], output:['document','dataset']},
  calculated: {analyst:['person','group'], input:['document','dataset'], method:['method'], output:['dataset']},
  compared: {analyst:['person','group'], input:['document','dataset'], method:['method'], output:['dataset']},
  agreed: {contractingParties:['person','group'], notary:['person'], document:['document']},
  manufactured: {worker:['person','group'], host:['person','group'], site:['place'], document:['document']},
  communicated: {possibleParticipants:['person','group'], document:['document']},
};
const recordTypes = {
  person:'history.person', document:'history.document', group:'history.institution',
  dataset:'history.dataset', method:'history.method', place:'history.place',
};
const requiredRoles = {
  recorded:['recorder','output'], calculated:['analyst','input','output'], compared:['analyst','input','method','output'],
  agreed:['contractingParties','document'], manufactured:['worker','host','site','document'], communicated:['possibleParticipants','document'],
};
const modalities = new Set(['attested', 'obligation', 'reconstruction', 'unavailable', 'ambiguous']);

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function byId(items) {
  const lookup = new Map();
  for (const item of items) {
    check(typeof item.id === 'string' && item.id.trim() && !lookup.has(item.id), '缺少 ID 或 ID 重复 ' + item.id);
    lookup.set(item.id,item);
  }
  return lookup;
}

function mentionKey(kind, label) {
  return kind + '/' + label.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function candidateId(packetId, kind, label) {
  return packetId + ':' + createHash('sha256').update(mentionKey(kind, label)).digest('hex').slice(0,16);
}

export function extractNetwork(packet, existing) {
  check(packet.version === 1 && packet.id, '提取输入版本无效');
  const sources = byId(packet.sources);
  const passages = byId(packet.passages);
  for (const source of sources.values()) {
    check(source.title && ['http:', 'https:'].includes(URL.parse(source.url)?.protocol), '来源缺标题或网址 ' + source.id);
    check(['primary-edition', 'research-article'].includes(source.kind), '未知来源类型 ' + source.kind);
  }

  const aliases = new Map();
  const identificationRecords = new Set();
  for (const entry of packet.identifications) {
    check(Object.hasOwn(recordTypes,entry.kind) && entry.label?.trim() && entry.reason?.trim(), '实体对齐缺分类、名称或依据');
    if (entry.recordId) {
      const record = existing.get(entry.recordId);
      check(record?.typeId === recordTypes[entry.kind], '实体对齐的既有记录类型不符 ' + entry.recordId);
      check(!identificationRecords.has(entry.recordId), '同一个既有对象需要一份统一的对齐记录 ' + entry.recordId);
      identificationRecords.add(entry.recordId);
    }
    for (const label of [entry.label,...entry.aliases]) {
      const key = mentionKey(entry.kind,label);
      check(!aliases.has(key), '同一提及匹配多个对齐记录 ' + label);
      aliases.set(key,entry);
    }
  }

  const records = new Map();
  function resolveMention(kind, label, passageId) {
    const match = aliases.get(mentionKey(kind,label));
    const name = match?.label ?? label;
    // A matching name in another passage is only a hint until identity is checked.
    const scope = match ? packet.id : packet.id + ":mention:" + passageId;
    const id = match?.recordId ?? candidateId(scope,kind,name);
    if (!records.has(id)) records.set(id,{
      id, kind, label:name, decision:match?.recordId?'reuse':'propose-new',
      identificationReason:match?.reason, mentions:[],
    });
    const node = records.get(id);
    if (!node.mentions.some(mention => mention.label === label && mention.passageId === passageId)) {
      node.mentions.push({label,passageId});
    }
    return id;
  }

  const events = new Map();
  for (const passage of passages.values()) {
    check(sources.has(passage.sourceId) && passage.locator?.trim() && passage.paraphrase?.trim(), '段落缺来源、定位或释义 ' + passage.id);
    for (const id of passage.dependsOn ?? []) check(id !== passage.id && passages.has(id), '段落引用未解析 ' + id);
    for (const item of passage.annotations) {
      check(Object.hasOwn(roleTypes,item.action) && modalities.has(item.modality), '未知动作或断言状态 ' + item.key);
      check(item.key?.trim() && item.time?.trim() && ['historical','historiography'].includes(item.origin), '活动缺事件键、时间或叙述归属');
      check(item.modality !== 'reconstruction' || item.origin === 'historiography', '后世重建归属错误 ' + item.key);
      check(item.modality === 'attested' || item.modality === 'reconstruction' || item.reason?.trim(), '待审内容缺少原因 ' + item.key);
      const {key,action,time,origin,modality} = item;
      const id = packet.id + ':activity:' + key;
      const event = events.get(key) ?? {id,action,time,origin,modality,roles:{},evidence:[]};
      check(event.action === action && event.time === time && event.origin === origin && event.modality === modality,
        '合并标注前须确认同一活动的时间、动作、归属和状态 ' + key);
      const localRoles = {};
      for (const [role, mentions] of Object.entries(item.roles)) {
        const allowed = roleTypes[action][role];
        check(allowed && mentions.length > 0, '动作 ' + action + ' 不接受角色 ' + role);
        localRoles[role] = mentions.map(([kind,label]) => {
          check(allowed.includes(kind) && label?.trim(), '角色与对象分类不相容 ' + role);
          return resolveMention(kind,label,passage.id);
        });
        event.roles[role] = [...new Set([...(event.roles[role] ?? []),...localRoles[role]])];
      }
      check(Object.keys(localRoles).length > 0, '段落标注缺少角色 ' + key);
      event.evidence.push({passageId:passage.id,roleAssertions:localRoles,reason:item.reason});
      events.set(key,event);
    }
  }

  const relations = [];
  const reviewQueue = [];
  for (const event of events.values()) {
    check(requiredRoles[event.action].every(role => event.roles[role]?.length), '活动缺少关键角色 ' + event.id);
    if (event.modality === 'unavailable' || event.modality === 'ambiguous') {
      reviewQueue.push(event);
    } else {
      relations.push({...event,reviewStatus:'candidate'});
    }
  }
  const graphIds = new Set(relations.flatMap(relation => Object.values(relation.roles).flat()));
  const bridges = relations.flatMap(producer => relations.flatMap(consumer => {
    if (producer.id === consumer.id) return [];
    const sharedIds = (producer.roles.output ?? []).filter(id => consumer.roles.input?.includes(id));
    return sharedIds.length ? [{producerId:producer.id,consumerId:consumer.id,sharedIds,basis:'output-reused-as-input'}] : [];
  }));
  return {
    format:'mailuo-network-candidates',
    version:1,
    sources:packet.sources,
    passages:packet.passages.map(({annotations,...passage}) => passage),
    records:[...records.values()].filter(record => graphIds.has(record.id)),
    relations,
    bridges,
    reviewQueue,
    reviewOnlyRecords:[...records.values()].filter(record => !graphIds.has(record.id)),
    contextSuggestions:packet.contextSuggestions.map(({eventKey,anchorId,reason}) => {
      const event = events.get(eventKey);
      check(event && relations.some(item => item.id === event.id) && existing.get(anchorId)?.fields.tier === 'macro' && reason?.trim(),
        '专题导航提议缺少有效活动、宏观锚点或组织理由 ' + eventKey);
      return {subjectId:event.id,anchorId,reason,basis:'editorial-navigation',reviewStatus:'candidate'};
    }),
  };
}

export function readPackRecords(directory) {
  const recordFiles = readdirSync(join(directory,'data','records'),{recursive:true})
    .filter(path => path.endsWith('.jsonl'))
    .map(path => join(directory,'data','records',path));
  for (const bundle of readdirSync(join(directory,'bundles'),{withFileTypes:true})) {
    if (bundle.isDirectory()) recordFiles.push(join(directory,'bundles',bundle.name,'records.jsonl'));
  }
  return new Map(recordFiles.flatMap(path => readFileSync(path,'utf8').split(/\r?\n/)
    .filter(line => line.trim()).map(line => {
      const record = JSON.parse(line);
      return [record.id,record];
    })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [input,pack] = process.argv.slice(2);
    const packet = JSON.parse(readFileSync(input ?? inputPath,'utf8'));
    console.log(JSON.stringify(extractNetwork(packet,readPackRecords(pack ?? packPath)),null,2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
