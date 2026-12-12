import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';
import {authoredStyleDiagnostics,authoredStyleWarning} from '../../apps/web-react/src/authored-style-warning.ts';

test('Newton cross-layer style warnings count failed saved targets independently of visibility',async()=>{
  const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const project=await decodeProject(await readFile(file));
  const {views,editor}=await decodeWorkspaceV3(JSON.stringify(project.workspace));
  const view=views.find(v=>v.id==='view:three-discoveries');
  for(const visible of [true,false]){
    for(const layer of view.authoredDisplay.layers)layer.visible=visible;
    const styles=prepareAuthoredStyles(view,editor.snapshot);
    assert.equal(styles.issues.length,20);
    assert.equal(authoredStyleDiagnostics(styles.issues).warningCount,20);
    assert.ok(styles.issues.every(issue=>styles.resolveEdge(issue).status==='invalid-target'));
    assert.equal(authoredStyleWarning(styles.issues),'跨层分支 · 20 处样式未生效');
  }
});

test('mixed issues retain unrelated warnings and count only unique, confirmed cross-layer targets',()=>{
  const branch={scope:'edge-branch',reason:'target-invalid',cause:'relation-display-layer-mismatch',displayId:'d',branchId:'b'};
  const other=[{...branch,cause:'role-missing'},{...branch,reason:'branch-missing'},{...branch,scope:'edge-display'}];
  assert.equal(authoredStyleWarning([]),'');
  assert.equal(authoredStyleWarning(other),'3 项作者样式目标需要检查');
  assert.equal(authoredStyleDiagnostics([...other,branch,branch,{...branch,displayId:"d2"}]).warningCount,5);
  assert.equal(authoredStyleWarning([...other,branch,branch,{...branch,displayId:'d2'}]),
    '跨层分支 · 2 处样式未生效；3 项作者样式目标需要检查');
});
