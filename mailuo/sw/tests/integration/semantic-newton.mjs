// Exercise the six bundled projects without writing to their directories or modifying source bytes.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
import {decodeWorkspaceV3,rebuildPortablePackRelations} from '../../dist/package-io/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';

const root=new URL('../../../案例项目/牛顿时代的科学协作/',import.meta.url);
const projects=(await readdir(root)).filter(file=>file.endsWith('.mlproj'));
assert.ok(projects.length>0);
const countDisplays=w=>w.views.reduce((n,v)=>n+v.authoredDisplay.relationDisplays.length,0);
async function diagnostics(workspace){
  const {views,editor}=await decodeWorkspaceV3(JSON.stringify(workspace));
  return views.flatMap(view=>projectAuthoredView(view,editor.snapshot).issues.map(issue=>JSON.stringify([view.id,issue]))).sort();
}
for(const file of projects){
  const base=await decodeProject(await readFile(new URL(file,root)));
  const original=base.workspace;
  const before=await diagnostics(original);
  const basic=await rebuildPortablePackRelations(original,42);
  assert.deepEqual(await diagnostics(basic),before);
  assert.deepEqual(await rebuildPortablePackRelations(basic,42),basic);
  assert.equal(basic.relations.reduce((n,r)=>n+r.mailuoSemantics.items.length,0),original.relations.length);
  assert.equal(countDisplays(basic),countDisplays(original));

  // Add a synthetic duplicate of a cited direct link only on displays with valid layer bindings.
  const candidate=structuredClone(original);
  const source=candidate.relations.find(r=>r.id==='rel:scribe');
  const id='zz:test-duplicate';
  assert.ok(source);
  candidate.relations.push({...structuredClone(source),id});
  for(const view of candidate.views){
    const {relationDisplays,nodeDisplays}=view.authoredDisplay;
    const belongs=display=>display.branches.every(branch=>
      nodeDisplays.find(node=>node.id===branch.nodeDisplayId)?.layerId===display.layerId);
    for(const display of relationDisplays.filter(d=>d.relationId===source.id&&belongs(d))){
      relationDisplays.push({...structuredClone(display),id:'zz:'+display.id,relationId:id});
    }
  }
  const extra=countDisplays(candidate)-countDisplays(original);
  assert.ok(extra>0);
  const rebuilt=await rebuildPortablePackRelations(candidate,42);
  assert.equal(rebuilt.relations.length,original.relations.length);
  assert.equal(rebuilt.relations.find(r=>r.id===source.id).mailuoSemantics.items.length,2);
  const citation=rebuilt.citations.find(c=>c.target.kind==='relation'&&c.target.id===source.id);
  assert.equal(citation.target.semanticId,'legacy-relation:'+source.id);
  assert.deepEqual(await rebuildPortablePackRelations(rebuilt,42),rebuilt);
  const changed=await replaceProjectWorkspace(base,new TextEncoder().encode(JSON.stringify(rebuilt)));
  const reopened=await decodeProject(await encodeProject(changed));
  assert.deepEqual(await diagnostics(reopened.workspace),before);
  assert.equal(countDisplays(reopened.workspace),countDisplays(original));
  console.log('PASS',file,{relations:original.relations.length,displays:countDisplays(original),extra,priorIssues:before.length});
}
