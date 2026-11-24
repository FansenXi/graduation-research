/** One-time migration of the bundled packs, not a reader for older user projects. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';

const root=resolve(import.meta.dirname,'..');
const names=['addressed_to','associated_with','attributed_to','authored','collaboration','context','corresponded_with',
  'data','discusses','documented_by','drilldown','economic_context','enables','experiment','feedback','foundation',
  'institutional_context','instrument','mediated_by','mentioned_in','mentions','method','publication','revision','transmission'];
const targets=new Set(names.map(name=>`history.rel.${name}`));
const packs=[
  ['domain-packs/history-of-science','5241b72c44b417294b7bc2f54f3fdd8ca70b3a2dae5f67d8344305f8839496cd'],
  ['domain-packs/history-seed','527bff0df8d47620a0d712e41f0934b5d3de11cc07fa93be2495802abfe39d70'],
  ['apps/web-react/public/packs/history-of-science','5241b72c44b417294b7bc2f54f3fdd8ca70b3a2dae5f67d8344305f8839496cd'],
  ['apps/web-react/public/packs/history-seed','527bff0df8d47620a0d712e41f0934b5d3de11cc07fa93be2495802abfe39d70'],
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const json=value=>JSON.stringify(value,null,2)+'\n';
const writes=[];
for(const [pack,expectedSchema] of packs){
  const base=join(root,pack),manifestPath=join(base,'manifest.json');
  const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
  if(manifest.schemas?.length!==1||manifest.schemas[0]!=='schemas/history-types.json')throw Error(`${pack}: unexpected schema`);
  const schemaPath=join(base,manifest.schemas[0]),raw=readFileSync(schemaPath);
  if(hash(raw)!==expectedSchema)throw Error(`${pack}: schema does not match the migration baseline`);
  const schema=JSON.parse(raw),found=new Set();
  for(const type of schema.relationTypes){
    const field=type.fields?.find(item=>item.id==='source_ids');
    if(targets.has(type.id)){
      if(type.version!==1||!field||field.dataType!=='array')throw Error(`${pack}: unexpected ${type.id} schema`);
      type.version=2;field.dataType='source-reference-list';found.add(type.id);
    }else if(field)throw Error(`${pack}: unlisted source_ids declaration ${type.id}`);
  }
  if(found.size!==targets.size)throw Error(`${pack}: migration type list is incomplete`);
  const sources=new Set();
  for(const shard of manifest.files){
    const bytes=readFileSync(join(base,shard.path));
    const lines=bytes.toString('utf8').split('\n').filter(line=>line.trim());
    if(hash(bytes)!==shard.sha256||lines.length!==shard.count)throw Error(`${pack}: invalid shard ${shard.path}`);
    if(shard.kind==='source')for(const line of lines)sources.add(JSON.parse(line).id);
  }
  let count=0;
  for(const shard of manifest.files.filter(item=>item.kind==='relation')){
    const file=join(base,shard.path),original=readFileSync(file,'utf8');
    const changed=original.split('\n').map(line=>{
      if(!line.trim())return line;
      const row=JSON.parse(line);
      if(!targets.has(row.typeId)||row.schemaVersion!==1||!Array.isArray(row.fields?.source_ids)||
        row.fields.source_ids.some(id=>typeof id!=='string'||!sources.has(id)))throw Error(`${pack}: invalid relation ${row.id}`);
      const version=/"schemaVersion"(\s*:\s*)1(?=\s*[,}])/g;
      if([...line.matchAll(version)].length!==1)throw Error(`${pack}: ambiguous relation version ${row.id}`);
      count++;return line.replace(version,(_match,spacing)=>`"schemaVersion"${spacing}2`);
    }).join('\n');
    shard.sha256=hash(Buffer.from(changed));writes.push([file,changed]);
  }
  writes.push([schemaPath,json(schema)],[manifestPath,json(manifest)]);
  console.log(pack,'types',found.size,'relations',count,'schema-before',expectedSchema,'schema-after',hash(Buffer.from(json(schema))));
}
// Every pack and all source references are checked before the first file changes.
for(const [file,content] of writes)writeFileSync(file,content);
