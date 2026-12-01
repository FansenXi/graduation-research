import type { EditOperation } from '../../command-engine/src/index.js';
import { emptyFieldSources, readFieldSources } from '../../core-model/src/field-sources.js';
import type { PortablePackV3 } from '../../package-io/src/index.js';

export interface FieldLiteratureIntent {
  recordId: string;
  fieldId: string;
  action: { kind: 'add' | 'remove'; sourceId: string } | { kind: 'create'; title: string };
}

type SourceWorkspace = Pick<PortablePackV3, 'records' | 'schema' | 'sources'>;

/** Link evidence to a field without changing its declared value. The service allocates a new identity once per create plan. */
export function planFieldLiterature(workspace: SourceWorkspace, intent: FieldLiteratureIntent, allocatedSourceId?: string) {
  const { recordId, fieldId, action } = intent;
  const record = workspace.records.find(item => item.id === recordId);
  const type = record && workspace.schema.recordTypes.find(item => item.id === record.typeId);
  if (!record || !type?.fields.some(field => field.id === fieldId)) throw Error('资料或字段已变化，请重新操作');
  const links = record.mailuoFieldSources === undefined ? emptyFieldSources() : readFieldSources(record.mailuoFieldSources, type.fields);
  if (!links) throw Error('资料文献关联包含无法识别的数据');

  const entry = links.fields.find(item => item.fieldId === fieldId);
  const ids = entry?.sourceIds ?? [];
  const sourceId = action.kind === 'create' ? allocatedSourceId : action.sourceId;
  if (typeof sourceId !== 'string' || !sourceId.trim() || sourceId.trim() !== sourceId) throw Error('文献标识无效');
  const operations: EditOperation[] = [];
  switch (action.kind) {
    case 'add':
      if (!workspace.sources.some(source => source.id === sourceId)) throw Error('文献已不存在');
      if (ids.includes(sourceId)) throw Error('该文献已关联');
      break;
    case 'remove':
      if (!ids.includes(sourceId)) throw Error('关联已变化，请重新操作');
      break;
    case 'create': {
      const title = typeof action.title === 'string' ? action.title.trim() : '';
      if (!title) throw Error('请填写文献标题');
      if (workspace.sources.some(source => source.id === sourceId) || ids.includes(sourceId)) throw Error('新文献标识冲突，请重试');
      operations.push({ type: 'source.upsert', value: { id: sourceId, title, reviewStatus: 'unverified' } });
      break;
    }
    default:
      throw Error('不支持的字段文献操作');
  }

  const sourceIds = action.kind === 'remove' ? ids.filter(id => id !== sourceId) : [...ids, sourceId];
  if (!entry) links.fields.push({ fieldId, sourceIds });
  else if (sourceIds.length) entry.sourceIds = sourceIds;
  else links.fields = links.fields.filter(item => item.fieldId !== fieldId);
  operations.push({ type: 'record.upsert', expectedRevision: record.revision ?? 0, value: { ...structuredClone(record), mailuoFieldSources: links } });
  return { operations, summary: { recordId, fieldId, sourceId, created: action.kind === 'create', sourceIds: [...sourceIds] } };
}

export interface SourceImportIntent { jsonl: string }

/** Parse the complete JSONL input before offering an atomic batch. Author-supplied source identities are preserved. */
export function planSourceImport(workspace: Pick<SourceWorkspace, 'sources'>, { jsonl }: SourceImportIntent) {
  if (typeof jsonl !== 'string') throw Error('请粘贴来源 JSONL');
  const seen = new Set(workspace.sources.map(source => source.id));
  const operations: EditOperation[] = [];
  const sourceIds: string[] = [];
  for (const [index, line] of jsonl.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const prefix = '第 ' + (index + 1) + ' 行';
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      throw Error(prefix + '无法解析为 JSON');
    }
    if (!value || typeof value.id !== 'string' || !value.id.trim() || typeof value.title !== 'string' || !value.title.trim()) {
      throw Error(prefix + '需要来源 ID 和标题');
    }
    const id = value.id.trim();
    if (seen.has(id)) throw Error(prefix + '来源 ID 已存在：' + id);
    seen.add(id);
    sourceIds.push(id);
    operations.push({ type: 'source.upsert', value: { ...value, id, reviewStatus: 'unverified' } });
  }
  if (!operations.length) throw Error('请粘贴来源 JSONL');
  return { operations, summary: { count: operations.length, sourceIds } };
}
