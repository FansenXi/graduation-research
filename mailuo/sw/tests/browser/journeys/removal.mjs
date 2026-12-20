import assert from 'node:assert/strict';
import {copyFile,readFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {semanticInspector} from './semantic-inspector.mjs';

export async function run({page,button,step,openProject,dir}){
  const original=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const sample=join(dir,'双层通信副本.mlproj');
  await copyFile(original,sample);
  const bytes=await readFile(sample),{workspace:initial}=await decodeProject(bytes);
  const originalDisplay=initial.views[0].authoredDisplay;
  const {badge,checkTeaching,panel}=semanticInspector(page,button);
  const contents=name=>page.getByRole('region',{name:'「'+name+'」的节点和关系'});
  const letters=contents('通信'),people=contents('人物');
  const person=host=>host.getByRole('button',{name:/^叶宁/});
  const review=page.getByRole('region',{name:'删除确认'});
  const selection=page.getByRole('dialog',{name:'选区删除预览'});

  async function layers(state){
    for(const [name,host] of [['通信',letters],['人物',people]]){
      if(!await host.isVisible())await button('展开「'+name+'」的内容').click();
      const removed=state==='record'||(name==='通信'&&state==='display');
      await host.getByText('节点 · '+(removed?1:2),{exact:true}).waitFor();
      await host.getByText('关系 · '+(['record','relation'].includes(state)?0:1),{exact:true}).waitFor();
      await host.getByRole('button',{name:/^陈冬/}).waitFor();
      assert.equal(await person(host).count(),removed?0:1,name+'层的叶宁显示数量');
    }
  }

  // Check the actual download, including identities, branch bindings and source references.
  async function download(name,state){
    const file=join(dir,name+'.mlproj');
    const [result]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await result.saveAs(file);
    const {workspace:w}=await decodeProject(await readFile(file));
    const a=w.views[0].authoredDisplay;
    assert.deepEqual(w.sources,initial.sources);
    assert.deepEqual(w.records,initial.records.filter(r=>state!=='record'||r.fields.name!=='叶宁'));
    assert.deepEqual(w.relations,['record','relation'].includes(state)?[]:initial.relations);
    assert.deepEqual(a.layers,originalDisplay.layers);
    assert.deepEqual(a.nodeDisplays,originalDisplay.nodeDisplays.filter(d=>
      state==='record'?d.entityId!=='person:a':state!=='display'||d.id!=='node:a:letters'));
    if(state==='display'){
      const [here,other]=originalDisplay.relationDisplays;
      assert.deepEqual(a.relationDisplays,[{...here,branches:here.branches.filter(b=>b.nodeDisplayId!=='node:a:letters')},other]);
    }else assert.deepEqual(a.relationDisplays,state==='original'?originalDisplay.relationDisplays:[]);
    return file;
  }

  async function history(action,state){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
    await layers(state);
  }

  await openProject(sample);
  await step('展开通信与人物，核对同一对人物在两层的显示和三条语义',async()=>{
    await layers('original');
    await badge(3).click();
    await checkTeaching('讲授天文学','陈冬','叶宁');
    await button('关闭关系详情',panel).click();
  });

  const issues=[];
  let displayCopy;
  for(const {kind,action,label,confirm,dialog} of [
    {kind:'display',action:'移除选中显示',label:'叶宁在通信层的显示',confirm:'确认移除显示',dialog:selection},
    {kind:'relation',action:'删除整条关系及所有判断',label:'两层共享的关系',confirm:'确认删除',dialog:review},
    {kind:'record',action:'删除共享记录',label:'叶宁的共享记录',confirm:'确认删除',dialog:review},
  ]){
    let canceled='取消',blocker;
    await step('查看删除影响 · '+label,async()=>{
      if(kind==='relation'){
        await badge(3).click();
        await checkTeaching('讲授天文学','陈冬','叶宁');
      }else await person(letters).click();
      if(kind==='record')await page.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();
      await button(action).click();
      const alert=dialog.getByRole('alert');
      await button(confirm,dialog).or(alert).first().waitFor();
      if(await alert.isVisible()){
        blocker=label+'：'+await alert.innerText();
        issues.push(blocker);
        if(await button('关闭',dialog).isVisible())canceled='关闭';
        return;
      }
      const text=await dialog.innerText();
      if(kind==='display'){
        assert.match(text,/叶宁 · 通信/);
        assert.match(text,/3 条关系分支/);
        const rows=await dialog.getByRole('listitem').allInnerTexts();
        for(const [meaning,role] of [['通信','发信人'],['师生','学生'],['共同研究','提议人']]){
          if(!rows.includes(meaning+' · 通信 · '+role))issues.push('移除预览未列出'+meaning+'的'+role);
        }
      }else{
        assert.match(text,/通信/);
        assert.match(text,/人物/);
        assert.match(text,kind==='record'?/1 条二元关系/:/2 处关系显示/);
      }
    });
    await step('取消删除，确认两层内容保持原样',async()=>{
      await button(canceled,dialog).click();
      await dialog.waitFor({state:'hidden'});
      await layers('original');
      await download(kind+'-取消','original');
    });
    if(blocker)continue;
    await step('再次操作并确认删除 · '+label,async()=>{
      if(kind==='record')await page.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();
      await button(action).click();
      await button(confirm,dialog).click();
      await dialog.waitFor({state:'hidden'});
      await layers(kind);
      await download(kind+'-确认',kind);
    });
    await step('撤销，核对两层恢复和来源',async()=>{
      await history('撤销','original');
      await download(kind+'-撤销','original');
    });
    await step('重做，核对两层范围和下载副本',async()=>{
      await history('重做',kind);
      const copy=await download(kind+'-重做',kind);
      if(kind==='display')displayCopy=copy;
    });
    await step('再次撤销，恢复三条语义',async()=>{
      await history('撤销','original');
      await badge(3).waitFor();
    });
  }
  if(displayCopy){
    await step('通过项目文件重新打开只移除一处显示的下载副本',async()=>{
      await button('项目文件').click();
      const choosing=page.waitForEvent('filechooser');
      await button('打开项目').click();
      const guard=page.getByRole('dialog',{name:'未保存的修改'});
      if(await guard.isVisible())await button('切换并打开',guard).click();
      await (await choosing).setFiles(displayCopy);
      await page.getByRole('region',{name:'项目文件'}).getByText(basename(displayCopy),{exact:true}).waitFor();
      await button('关闭项目文件').click();
      await layers('display');
    });
    await step('切换到人物层，复查师生方向、三条语义与来源',async()=>{
      await button('选择「人物」').click();
      await badge(3).click();
      await checkTeaching('讲授天文学','陈冬','叶宁');
    });
  }
  assert.deepEqual(await readFile(original),bytes);
  assert.deepEqual(await readFile(sample),bytes);
  assert.deepEqual(issues,[]);
}
