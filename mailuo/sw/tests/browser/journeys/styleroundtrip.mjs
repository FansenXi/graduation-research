// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs styleroundtrip /tmp/style-check 1440
import assert from 'node:assert/strict';
import {readFile,copyFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/project-codec.js';
import {inspectLayer} from '../authoring/geometry.mjs';
import {watchCanvas} from '../authoring/stable-canvas.mjs';

const original=new URL('../../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url);
// Use MAILUO_RAPID_STYLE=1 to continue editing as soon as the panel
// reflects a change, without waiting for individual pending inputs to settle.
const rapid=process.env.MAILUO_RAPID_STYLE==='1';

function verifyExport(before,after,branchId){
  // Only this rule's generated ID is variable. Compare the complete workspace,
  // including document citations, both layers, old style extensions and roles.
  const expected=structuredClone(before),styles=expected.views[0].authoredStyles;
  const id=after.views[0].authoredStyles.node.rules[0].id;
  assert.ok(id);
  styles.node={
    defaults:{shape:'square'},
    rules:[{id,priority:0,match:{typeId:'fixture.person',field:{fieldId:'name',equals:'甲'}},style:{stroke:'#ffffff'}}],
    layers:[{layerId:'layer:letters',style:{fill:'#18def2'}}],
    displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#f83046'}}],
  };
  styles.edge.displays[0].style={widthPx:6,line:'dashed',color:'#e629ed',name:'往来信件',
    roleLabels:true,direction:{fromRole:'sender',toRole:'recipient'}};
  styles.edge.displays[0].branches=[{branchId,style:{color:'#fad33c'}}];
  assert.deepEqual(after,expected);
}

// No active selection: highlight colours would mask the actual saved styles.
// Sample the screenshot around both live markers and inside each half-line.
async function checkPixels(page,dir,file,frame,branchId){
  const [a,b]=['甲','乙'].map(name=>frame.nodes.find(n=>n.name===name&&n.inside));
  assert.ok(a&&b&&a.x<b.x);
  assert.equal(frame.relations[0].hits,2);
  const shot=await page.screenshot({path:join(dir,file+'.png'),scale:'css'});
  const counts=await page.evaluate(async({png,a,b})=>{
    const image=new Image();image.src='data:image/png;base64,'+png;await image.decode();
    const ctx=new OffscreenCanvas(image.width,image.height).getContext('2d');
    ctx.drawImage(image,0,0);
    const bytes=ctx.getImageData(0,0,image.width,image.height).data;
    const pixel=(x,y)=>{
      const i=(Math.round(y)*image.width+Math.round(x))*4;
      return [bytes[i],bytes[i+1],bytes[i+2]];
    };
    const around=(p,test)=>{
      let count=0;
      for(let x=-7;x<=7;x++)for(let y=-7;y<=7;y++)if(test(...pixel(p.x+x,p.y+y)))count++;
      return count;
    };
    const segment=(from,to)=>{
      let yellow=0,purple=0,blank=0;
      const length=Math.hypot(to.x-from.x,to.y-from.y);
      for(let d=length*.1;d<length*.4;d++){
        const [r,g,b]=pixel(from.x+(to.x-from.x)*d/length,from.y+(to.y-from.y)*d/length);
        if(r>b+64&&g>b+64)yellow++;
        if(r>g+64&&b>g+64)purple++;
        if(Math.max(r,g,b)<48)blank++;
      }
      return {yellow,purple,blank};
    };
    return {red:around(a,(r,g,b)=>r>g+100&&r>b+100),white:around(a,(r,g,b)=>Math.min(r,g,b)>160),
      cyan:around(b,(r,g,b)=>g>r+100&&b>r+100),sender:segment(a,b),recipient:segment(b,a)};
  },{png:shot.toString('base64'),a,b});
  await writeFile(join(dir,file+'.json'),JSON.stringify({frame,counts,branchId,rapid},null,2));
  assert.ok(counts.red>8&&counts.white>3&&counts.cyan>8,'未辨认出白边红色的甲与青色的乙');
  for(const role of ['sender','recipient']){
    const color=role===branchId?'yellow':'purple';
    assert.ok(counts[role][color]>12&&counts[role].blank>5,role+' 分支虚线颜色或间隔不符');
  }
}

export async function run({page,step,button,openProject,dir}){
  const input=join(dir,'两层通信.mlproj');
  await copyFile(original,input);
  const bytes=await readFile(input),{workspace}=await decodeProject(bytes);
  await openProject(input);
  const viewport=await watchCanvas(page);
  const inspect=async()=>{
    await page.mouse.move(5,5);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    return inspectLayer(page,workspace,'通信');
  };
  const node=page.getByRole('complementary',{name:'节点样式'});
  const edge=page.getByRole('complementary',{name:'关系线样式'});
  const field=(panel,name)=>panel.getByLabel(name,{exact:true});
  let branchId;
  const applied=async()=>{
    if(rapid)return;
    await page.getByRole('status',{name:'待处理输入'}).waitFor({state:'hidden'});
    assert.equal(await page.getByRole('alert').count(),0);
  };
  const row=(panel,name)=>panel.getByRole('group',{name:name+'属性',exact:true});
  await step('选中通信层的甲，打开节点样式',async()=>{
    const frame=await inspect();
    const sender=frame.nodes.find(n=>n.name==='甲'&&n.inside);
    await page.mouse.click(sender.x,sender.y);
    await button('编辑节点样式').click();
    await node.waitFor();
    await viewport.verify(node);
  });
  await step('将视图默认标记设为方形',async()=>{
    await field(node,'节点样式作用范围').selectOption('view');
    await field(node,'形状值').selectOption('square');
    await row(node,'形状').getByText('本范围：方形').waitFor();
    await applied();
  });
  await step('按甲的姓名建立匹配规则，给他在两层的标记描白边',async()=>{
    await field(node,'节点样式作用范围').selectOption('rule');
    await node.getByText('创建规则',{exact:true}).click();
    await field(node,'新节点规则范围').selectOption('field');
    await field(node,'新节点规则字段').selectOption('name');
    await button('添加规则',node).click();
    await applied();
    await field(node,'描边值').fill('#ffffff');
    await row(node,'描边').getByText('本范围：#ffffff').waitFor();
    await applied();
  });
  await step('通信层填充青色',async()=>{
    await field(node,'节点样式作用范围').selectOption('layer');
    await field(node,'填充值').fill('#18def2');
    await row(node,'填充').getByText('本范围：#18def2').waitFor();
    await applied();
  });
  await step('只把发件人甲改成红色',async()=>{
    await field(node,'节点样式作用范围').selectOption('node-display');
    await field(node,'填充值').fill('#f83046');
    await row(node,'填充').getByText('本范围：#f83046').waitFor();
    await applied();
  });
  await step('撤销单个节点改色',async()=>{
    await button('撤销上一步',node).click();
    await row(node,'填充').getByText('本范围：#f83046').waitFor({state:'hidden'});
    await row(node,'填充').getByText(/继承：#18def2/).waitFor();
    assert.equal(await button('清除填充',node).isDisabled(),true);
    assert.equal(await field(node,'填充值').inputValue(),'#18def2');
    await applied();
  });
  await step('重做单个节点改色',async()=>{
    await button('重做上一步',node).click();
    await row(node,'填充').getByText('本范围：#f83046').waitFor();
    await applied();
    await button('完成',node).click();
    await node.waitFor({state:'hidden'});
  });
  await step('点击空白处，核对两人的填充色',async()=>{
    const {canvas}=await inspect();
    await page.mouse.click(canvas.left+canvas.width*.5,canvas.top+canvas.height*.25);
    await page.mouse.move(4,4);
  });
  await step('点击通信线中点，在整条显示上改线宽，不默认选择分支',async()=>{
    const frame=await inspect();
    const [a,b]=['甲','乙'].map(name=>frame.nodes.find(n=>n.name===name&&n.inside));
    await page.mouse.click((a.x+b.x)/2,(a.y+b.y)/2);
    await button('编辑线条样式').waitFor();
    assert.equal(await button('移除此分支').count(),0);
    await button('编辑线条样式').click();
    const scope=field(edge,'作用范围');
    assert.equal(await scope.inputValue(),'display');
    await viewport.verify(edge);
    assert.equal(await scope.locator('option[value=branch]').isDisabled(),true);
    await field(edge,'线宽值').fill('6');
    await row(edge,'线宽').getByText('本范围：6 像素').waitFor();
    await applied();
  });
  await step('完成整条线的修改，重新点选单个分支',async()=>{
    await button('完成',edge).click();
    await edge.waitFor({state:'hidden'});
    const frame=await inspect();
    const pt=frame.relations[0].click;
    assert.ok(pt,'通信层没有可单独选中的关系分支');
    const [a,b]=['甲','乙'].map(name=>frame.nodes.find(n=>n.name===name));
    branchId=pt.x<(a.x+b.x)/2?'sender':'recipient';
    await page.mouse.click(pt.x,pt.y);
    const scope=page.getByRole('region',{name:'当前关系线'});
    await scope.getByText(branchId==='sender'?'发件人':'收件人',{exact:true}).waitFor();
    await button('编辑线条样式').click();
    await edge.waitFor();
    assert.equal(await field(edge,'作用范围').inputValue(),'branch');
    assert.equal(await field(edge,'线宽值').inputValue(),'6');
    assert.equal(await button('清除线宽',edge).isDisabled(),true);
  });
  await step('将六像素宽的通信线设为紫色虚线',async()=>{
    await field(edge,'作用范围').selectOption('display');
    await row(edge,'线宽').getByText('本范围：6 像素').waitFor();
    await applied();
    await field(edge,'线型值').selectOption('dashed');
    await row(edge,'线型').getByText('本范围：虚线').waitFor();
    await applied();
    await field(edge,'颜色值').fill('#e629ed');
    await row(edge,'颜色').getByText('本范围：#e629ed').waitFor();
    await applied();
  });
  await step('显示通信方向、名称和角色标签',async()=>{
    await field(edge,'方向值').selectOption('arrow');
    await applied();
    assert.equal(await field(edge,'起点角色').inputValue(),'sender');
    assert.equal(await field(edge,'终点角色').inputValue(),'recipient');
    await field(edge,'角色标签值').selectOption({label:'按缩放与可用空间自动显示'});
    await applied();
    await field(edge,'名称值').fill('往来信件');
    await row(edge,'名称').getByText('本范围：往来信件').waitFor();
    await applied();
  });
  await step('只将当前分支设为黄色',async()=>{
    await field(edge,'作用范围').selectOption('branch');
    await field(edge,'颜色值').fill('#fad33c');
    await row(edge,'颜色').getByText('本范围：#fad33c').waitFor();
    await applied();
  });
  await step('撤销分支颜色，核对继承紫色',async()=>{
    await button('撤销上一步',edge).click();
    await row(edge,'颜色').getByText('本范围：#fad33c').waitFor({state:'hidden'});
    await row(edge,'颜色').getByText(/继承：#e629ed/).waitFor();
    assert.equal(await button('清除颜色',edge).isDisabled(),true);
    await applied();
    assert.equal(await field(edge,'颜色值').inputValue(),'#e629ed');
  });
  await step('重做分支改色',async()=>{
    await button('重做上一步',edge).click();
    await row(edge,'颜色').getByText('本范围：#fad33c').waitFor();
    await applied();
    await button('关闭关系线样式').click();
    await button('关闭关系详情').click();
    await page.mouse.move(5,5);
  });
  await step('回到画布查看两端不同颜色',async()=>{
    await viewport.finish();
    await checkPixels(page,dir,'styled',await inspect(),branchId);
  });
  const copy=join(dir,'通信样式.mlproj');
  await step('下载样式副本',async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await download.saveAs(copy);
    await button('关闭项目文件').click();
    const {workspace:after}=await decodeProject(await readFile(copy));
    verifyExport(workspace,after,branchId);
  });
  await step('从工作区回到首页',async()=>{
    await button('返回工作区首页').click();
    await button('返回首页',page.getByRole('dialog',{name:'未保存的修改'})).click();
    await button('新建项目').waitFor();
  });
  await openProject(copy);
  await step('复开副本，复核节点与两条分支的颜色',async()=>{
    await checkPixels(page,dir,'reopened',await inspect(),branchId);
  });
  await step('放大通信关系，核对名称、两端角色和原件完整性',async()=>{
    const {nodes:[a,b]}=await inspect();
    await page.mouse.move((a.x+b.x)/2,(a.y+b.y)/2);
    for(let i=0;i<8&&await page.evaluate(()=>window.__spatialDebug.snapshot().zoom<.95);i++){
      await page.mouse.wheel(0,-125);
      await page.waitForTimeout(350);
    }
    await page.locator('[data-authored-edge-label]:visible').first().waitFor();
    const {roles}=await inspect();
    assert.deepEqual(roles.map(r=>r.text).sort(),['往来信件 · 发件人','往来信件 · 收件人'].sort());
    for(const path of [original,input])assert.deepEqual(await readFile(path),bytes,'输入文件发生变化');
  });
}
