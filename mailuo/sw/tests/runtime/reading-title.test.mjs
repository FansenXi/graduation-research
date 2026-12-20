import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {build} from 'esbuild';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';

const result=await build({stdin:{resolveDir:process.cwd(),contents:
  "export * from './apps/web-react/src/authored-node-styles.ts'; export {readingDate} from './apps/web-react/src/spatial/interaction/pyramid-labels.ts';"},
  bundle:true,format:'esm',platform:'node',write:false});
const {authoredNodeLabel,buildAuthoredCanvasNodeStyles,readingDate}=await import(
  'data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

test('the Newton publication view shows the book year once and keeps each layer qualifier and source field',async()=>{
  const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const {workspace}=await decodeProject(await readFile(file));
  const {views,editor}=await decodeWorkspaceV3(JSON.stringify(workspace));
  const view=views.find(v=>v.id==='view:network');
  const before=structuredClone(view);
  const graph=editor.snapshot;
  const {styles}=buildAuthoredCanvasNodeStyles(view,graph,editor.schema.toJSON(),{recordName:id=>id,sourceName:id=>id});
  for(const name of ['《彗星概要》1705','《原理》1687 初版']){
    const matches=[...styles.values()].filter(style=>graph.records.get(style.stages.selected.entityId).fields.name===name);
    assert.ok(matches.length);
    for(const style of matches){
      for(const stage of ['detail','selected']){
        assert.equal(authoredNodeLabel(style,stage,name,'开卷导览'),name+' · 开卷导览');
        assert.equal(authoredNodeLabel(style,stage,name),name);
        assert.equal(authoredNodeLabel(style,stage,name,'  '+name+' '),name);
        assert.equal(authoredNodeLabel(style,stage,name,name+'手稿'),name+' · '+name+'手稿');
        assert.deepEqual(style.stages[stage].label.fields.map(f=>f.fieldId),['name','date_hint']);
      }
    }
  }
  assert.deepEqual(view,before);
});

test('date suppression respects configured field roles, separator, fallbacks and a chapter with the same digits',()=>{
  const name='《星表》1725';
  const fields=[{fieldId:'book',value:name},{fieldId:'published',value:'1725'},{fieldId:'chapter',value:'1725'}];
  const selected={style:{labels:{detail:{separator:' | '}}},label:{fields,sourceStage:'detail',text:'《星表》1725 | 1725 | 1725'}};
  const style={stages:{selected},fieldRoles:{label:'book',date:'published'}};
  assert.equal(authoredNodeLabel(style,'selected',name),'《星表》1725 | 1725');
  fields[1].fallbackUsed=true;
  assert.equal(authoredNodeLabel(style,'selected',name),selected.label.text);
  fields[1].fallbackUsed=false;
  style.fieldRoles.date='other';
  assert.equal(authoredNodeLabel(style,'selected',name),selected.label.text);
});

test('zoom dates survive codes, longer dates, dual years and partial ranges',()=>{
  const atZoom=(label,dateLabel='1705')=>readingDate({label,dateLabel},2,true,true);
  for(const label of ['1705 年的预言','《彗星概要》1705','勘误（1705）'])assert.equal(atZoom(label),undefined);
  for(const label of ['11705','17050','A1705','A-1705','第1705号','1705/6','1705–1758','1687 – 1705','1705-02-03','1705 年 2 月','1705 年至 1758 年','1687 年至 1705 年'])
    assert.equal(atZoom(label),'1705',label);
  assert.equal(atZoom('1705 年的预言','1705–1758'),'1705–1758');
  assert.equal(atZoom('1705 年的预言','1705-10-18'),'1705-10-18');
  assert.equal(atZoom('《回忆录》1705–1758','1705–1758'),undefined);
});
