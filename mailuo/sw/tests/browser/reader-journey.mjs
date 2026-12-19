// From sw, after build: node tests/browser/reader-journey.mjs /tmp/newton-reader [wide|narrow]
// Run both sizes by default. A new directory per viewport protects earlier evidence.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';

const sizes={wide:{width:1440,height:900},narrow:{width:1024,height:768},original:{width:1280,height:800}};
const sw=fileURLToPath(new URL('../../',import.meta.url));
const site=process.env.MAILUO_SERVICE_SITE||join(sw,'apps/web-react/dist');
const source=process.env.MAILUO_READER_PROJECT?resolve(process.env.MAILUO_READER_PROJECT):resolve(sw,'../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj');
const hash=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const gravity='用引力解释天体运动',printing='1686 年呈交与印刷决定',halley='埃德蒙·哈雷';
const edition='《原理》1687 初版',otherBook='《彗星概要》1705';
const white='白光由不同色光组成',prism='棱镜与光谱实验',newton='艾萨克·牛顿';
const errata='牛顿致哈雷：传递《原理》勘误',optics='《光与颜色新理论书信》';
const comet='预言彗星再次回归',sighting='1758 年末再次观测到彗星',observer='约翰·格奥尔格·帕利奇';
export const newtonCase={gravity,printing,halley,edition,otherBook,white,prism,newton,errata,optics,comet,sighting,observer};

// The canvas draws the dots in WebGL. Read their screen centres and links only
// after a real interaction. Inspect rendered text separately from the scene model.
export function observe(){
  const visible=el=>!!el?.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&Number(getComputedStyle(el).opacity)>.01;
  const canvas=[...document.querySelectorAll('.spatial-canvas-host canvas')].find(visible);
  if(!canvas)return {};
  const rect=canvas.getBoundingClientRect();
  const d=window.__spatialDebug?.diagnose();
  if(!d)return {canvas:rect.toJSON()};
  const labels=new Map([...document.querySelectorAll('.spatial-label')].map(el=>[el.dataset.renderId,el]));
  const points=d.nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>{
    const el=labels.get(n.renderId),text=el?.querySelector('.spatial-label-text'),sub=el?.querySelector('.spatial-label-sub');
    const title=visible(el)&&visible(text),area=title?el.getBoundingClientRect():undefined;
    const clipped=node=>{
      const range=document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].some(r=>[rect,area].some(b=>
        r.left<b.left-1||r.right>b.right+1||r.top<b.top-1||r.bottom>b.bottom+1));
    };
    const x=n.screen.x+rect.left,y=n.screen.y+rect.top;
    return {id:n.renderId,name:text?.textContent,layer:n.layerId,x,y,opacity:n.frame.opacity,
      inside:n.screen.inFront&&x>=rect.left&&x<rect.right&&y>=rect.top&&y<rect.bottom,
      title,area:area?.toJSON(),selected:n.renderId===d.readingSubjectRenderId,
      ...(title?{clipped:clipped(text),subtitle:visible(sub)&&!clipped(sub)?sub.innerText:'',
        textOpacity:Number(getComputedStyle(el).opacity),
        color:getComputedStyle(el).color,style:{...el.dataset}}:{})};
  });
  const planeTitles=[...document.querySelectorAll('.reading-plane-title')].filter(visible)
    .map(e=>({title:e.innerText,b:e.getBoundingClientRect().toJSON()}));
  const names=new Map(points.map(p=>[p.id,p.name]));
  // Check the rendered labels independently of frame.visibility. A masked node
  // may have left the WebGL picking set while stale DOM text is still present.
  const titles=[...labels.values()].filter(visible).map(el=>({id:el.dataset.renderId,layer:el.dataset.layer,
    name:el.querySelector('.spatial-label-text')?.textContent}));
  return {canvas:rect.toJSON(),points,planeTitles,links:d.readingLinks.length,readingLinks:d.readingLinks,
    planes:d.readingPlanes,mode:document.querySelector('[aria-label="阅读范围"] [aria-pressed="true"]')?.textContent,titles,
    camera:window.__spatialDebug.snapshot().camera,current:d.readingLayerId,subject:d.readingSubjectRenderId,
    selection:names.get(d.readingSubjectRenderId),trail:(d.trailRenderIds??[]).map(id=>names.get(id)),
    segments:d.readingTrail,related:(d.relatedRenderIds??[]).map(id=>names.get(id)),next:names.get(d.nextRenderId),
    hud:document.querySelector('.canvas-status-count')?.textContent};
}

const titles=(step,layer)=>step.points.filter(p=>p.title&&p.layer.endsWith(':'+layer)).map(p=>p.name);
export function comparePositions(a,b){
  const before=new Map(a.points.map(p=>[p.id,p]));
  assert.equal(a.points.length,b.points.length);
  const max=Math.max(...b.points.map(p=>Math.hypot(p.x-before.get(p.id).x,p.y-before.get(p.id).y)));
  assert.ok(max<1,`${a.key} → ${b.key} 最大位移 ${max} px`);
}

async function openReader(page,url,file,dir,log){
  page.setDefaultTimeout(10000);
  page.on('pageerror',err=>log.errors.push(err.message));
  const button=name=>page.getByRole('button',{name,exact:true});
  const label=name=>page.locator('.spatial-label:visible').filter({has:page.getByText(name,{exact:true})});
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const save=()=>writeFile(join(dir,'steps.json'),JSON.stringify(log,null,2));
  const frames={};
  async function step(key,action,interact){
    const entry={key,img:key+'.png',action};
    log.steps.push(entry);
    const start=Date.now();
    try{
      await interact();
      if(action[0]!=='hover')await page.mouse.move(4,4);
      if(key!=='home'){
        await page.waitForTimeout(500);
        await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
        await page.waitForTimeout(250);
      }
    }catch(err){entry.failure=err.message;throw err;}
    finally{
      entry.ms=Date.now()-start;
      await page.screenshot({path:join(dir,entry.img)});
      Object.assign(entry,await page.evaluate(observe));
      frames[key]=entry;
      await save();
      console.log(log.viewport.width,key,entry.selection??'',entry.points?.length??'',entry.trail??[]);
    }
  }
  // DOM labels have pointer-events:none. A mouse click on the visible title is
  // dispatched to the canvas underneath, exactly as it is for a human reader.
  async function point(key,name,hover=false){
    const action=[hover?'hover':'click',(hover?'悬停':'点选')+name];
    await step(key,action,async()=>{
      const b=await label(name).boundingBox();
      assert.ok(b,'找不到画布标题 '+name);
      const x=b.x+b.width/2,y=b.y+b.height/2;
      action.push(x,y);
      if(hover)await page.mouse.move(x,y);
      else await page.mouse.click(x,y);
    });
  }
  // Start by opening the text, then close it to compare full-width projections.
  // Locate it from the visible title in the last saved projection.
  async function marker(key,name,first=false){
    const before=Object.values(frames).at(-1);
    const point=before.points.find(p=>p.name===name&&p.title&&p.inside);
    assert.ok(point,'找不到画面上带标题的标记 '+name);
    await step(first?key+'-selection':key,['click','点标记 '+name,point.x,point.y],()=>page.mouse.click(point.x,point.y));
    if(first){
      const picked=frames[key+'-selection'];
      assert.equal(picked.selection,name);
      assert.deepEqual(picked.camera,before.camera,'单击应保留镜头');
      assert.equal(await button('详情').getAttribute('aria-expanded'),'false','单击应保留收起的详情栏');
      await press(key+'-reading','详情','打开所选节点的正文');
      assert.equal(await button('详情').getAttribute('aria-expanded'),'true');
      assert.ok(await page.getByRole('region',{name:'记录内容'}).getByRole('heading',{name}).isVisible());
      await press(key,'详情','主动收起详情，恢复完整画布');
    }
    assert.equal(await button('详情').getAttribute('aria-expanded'),'false',key+' 继续浏览应尊重手动收起详情的选择');
  }
  const press=(key,title,why)=>step(key,['button',why,title],()=>button(title).click());
  const down=(key,to)=>press(key,'向下读','向下读到'+to);
  async function zoom(key,why,x,y){
    await step(key,['wheel',why,x,y,-110,2],async()=>{
      await page.mouse.move(x,y);
      for(let i=0;i<2;i++){await page.mouse.wheel(0,-110);await page.waitForTimeout(240);}
    });
  }

  await step('home',['home','首页'],async()=>{
    await page.goto(url);
    await button('打开项目').waitFor();
  });
  await step('overview',['pick','打开牛顿分类阅读副本'],async()=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('打开项目').click()]);
    await chooser.setFiles(file);
    await page.getByRole('button',{name:'逐层展开',exact:true,pressed:true}).waitFor({timeout:30000});
    await label(white).waitFor({timeout:30000});
    await page.getByText('已打开项目',{exact:true}).waitFor({state:'hidden'});
  });
  assert.equal(await button('详情').getAttribute('aria-expanded'),'false');
  assert.equal(await button('层级').getAttribute('aria-expanded'),'false');
  return {page,button,label,panel,frames,step,point,marker,press,down,zoom,dir};
}

async function explore({page,button,label,panel,frames,step,point,marker,press,down,zoom}){
  const view=frames.overview.canvas;
  await zoom('overview-zoom','在底层书稿附近放大两格',view.left+view.width*.53,view.top+view.height*.74);
  await press('overview-fit','适配视图','恢复全景');
  await marker('gravity',gravity,true);
  await down('printing',printing);
  await down('halley',halley);
  await down('edition',edition);
  // A close neighbour may not have an always-on title. Explore the first
  // visible square on the right and verify its hover title before choosing it.
  const bookRow=frames.edition.points,current=bookRow.find(p=>p.selected);
  const adjacent=bookRow.filter(p=>p.inside&&p.layer===current.layer&&p.x>current.x&&Math.abs(p.y-current.y)<2)
    .sort((a,b)=>a.x-b.x)[0];
  assert.ok(adjacent,'初版右侧没有同排书稿');
  await step('hover-book',['hover','悬停初版右侧同一行的方块',adjacent.x,adjacent.y],
    ()=>page.mouse.move(adjacent.x,adjacent.y));
  await label(otherBook).and(page.locator('[data-hovered="true"]')).waitFor();
  await step('other-book',['click','点选'+otherBook,adjacent.x,adjacent.y],
    ()=>page.mouse.click(adjacent.x,adjacent.y));
  await press('back-edition','沿来路返回','先返回刚才选中的初版');
  await press('back-halley','沿来路返回','换书后返回人物层');

  await marker('white',white);
  await down('prism',prism);
  await down('newton',newton);
  await step('hover-step',['hover','悬停向下读，辨认默认去向','向下读'],()=>button('向下读').hover());
  await down('errata',errata);
  await press('back-newton','沿来路返回','回到牛顿，找另一份光学材料');
  await point('hover-optics',optics,true);
  async function follow(key,layer,target){
    await press(key+'-routes','详情','查看当前节点的层间去向');
    await press(key+'-follow','前往 '+layer+' · '+target,'沿关联路线阅读'+target);
    await press(key,'详情','收起详情，核对画布来路');
  }
  await follow('optics','著作、书信与手稿',optics);
  const book=frames.optics.points.find(p=>p.selected&&p.title&&p.inside);
  assert.equal(book?.name,optics);
  await zoom('zoom-2','对着光学书信放大两格',book.x,book.y);
  await zoom('zoom-4','再放大两格',book.x,book.y);
  await press('optics-details','详情','查看光学书信的摘要和来源');
  const record=panel.getByRole('region',{name:'记录内容'});
  await record.getByRole('heading',{name:optics,exact:true}).waitFor();
  assert.match(await record.locator('.record-lead').innerText(),/奥尔登堡/);
  await record.getByRole('heading',{name:'来源',exact:true}).waitFor();
  await record.getByRole('link').first().waitFor();
  await press('close-optics','详情','收起光学书信的摘要和来源');
  await panel.waitFor({state:'hidden'});
  await press('fit','适配视图','恢复书信所在的四层空间');

  await marker('comet',comet);
  await down('sighting',sighting);
  await follow('observer','人物',observer);
  await press('details','详情','查看实际观测者的记录');
  await panel.getByRole('heading',{name:observer,exact:true}).waitFor();
  await press('close-details','详情','收起观测者记录');
  await panel.waitFor({state:'hidden'});

  await marker('gravity-again',gravity);
  await follow('newton-gravity','人物',newton);
  const x=Math.round(view.left+view.width*.8),y=Math.round(view.top+view.height*.62);
  await step('orbit',['drag','在空隙向右下方转动视角',x,y,x+130,y+53,'right'],async()=>{
    await page.mouse.move(x,y);
    await page.mouse.down({button:'right'});
    await page.mouse.move(x+130,y+53,{steps:16});
    await page.mouse.up({button:'right'});
  });
  await press('upright','适配视图','恢复人物层取景');

  // Check the saved views after collection so an incorrect accent doesn't mask
  // problems further down a route. No graph state is used to drive navigation.
  for(const [key,expected,path] of [
    ['gravity',gravity,[]],['printing',printing,[gravity]],['halley',halley,[gravity,printing]],
    ['edition',edition,[gravity,printing,halley]],['other-book',otherBook,[]],['back-edition',edition,[gravity,printing,halley]],['back-halley',halley,[gravity,printing]],
    ['white',white,[]],['prism',prism,[white]],['newton',newton,[white,prism]],
    ['errata',errata,[white,prism,newton]],['back-newton',newton,[white,prism]],
    ['optics',optics,[white,prism,newton]],['comet',comet,[]],['sighting',sighting,[comet]],
    ['observer',observer,[comet,sighting]],['close-details',observer,[comet,sighting]],
    ['gravity-again',gravity,[]],['newton-gravity',newton,[gravity]],
  ]){
    const frame=frames[key];
    assert.equal(frame.selection,expected,key);
    assert.ok(frame.points.some(p=>p.selected&&p.title&&p.inside&&!p.clipped),key+' 选中项不可辨认');
    assert.deepEqual(frame.trail,path,key+' 来路不一致');
    const labels=new Map(frame.points.map(p=>[p.id,p.name]));
    const pairs=frame.segments.map(s=>[labels.get(s.fromRenderId),labels.get(s.toRenderId)]);
    assert.deepEqual(pairs,path.slice(1).map((name,i)=>[path[i],name]),key+' 历史线段');
    for(const name of path)assert.ok(frame.points.some(p=>p.name===name&&p.title&&p.inside&&!p.clipped&&
      p.style.readingTrail==='true'),key+' 看不到来路 '+name);
  }
  assert.equal(frames.overview.points.length,52);
  assert.equal(frames.overview.points.filter(p=>p.inside).length,52);
  assert.equal(frames.newton.next,errata);
  assert.equal(frames['hover-step'].selection,newton);
  assert.ok(frames['hover-step'].points.some(p=>p.name===errata&&p.style?.hovered==='true'&&!p.clipped),
    '悬停向下读时勘误信未亮起');
  for(const key of ['zoom-2','zoom-4','optics-details','close-optics','fit']){
    assert.equal(frames[key].selection,optics,key);
    assert.deepEqual(frames[key].trail,[white,prism,newton],key);
  }
  assert.ok(frames.newton.related.includes(optics));
  assert.ok(frames.newton.points.some(p=>p.name===optics&&p.style?.readingRelated==='true'&&!p.clipped));
  assert.ok(frames['newton-gravity'].related.includes(edition));
  assert.ok(!frames['newton-gravity'].related.includes(optics));
  assert.ok(frames['hover-optics'].points.some(p=>p.name===optics&&p.style?.hovered==='true'));
  comparePositions(frames.overview,frames['overview-fit']);
  comparePositions(frames.edition,frames['other-book']);
  comparePositions(frames.edition,frames['back-edition']);
  comparePositions(frames.halley,frames['back-halley']);
  comparePositions(frames.newton,frames['back-newton']);
  comparePositions(frames.observer,frames['close-details']);
  comparePositions(frames.optics,frames.fit);
  comparePositions(frames['newton-gravity'],frames.upright);
  for(const key of ['overview-zoom','zoom-2','zoom-4']){
    const frame=frames[key];
    assert.equal(Number.parseInt(frame.hud,10),frame.points.filter(p=>p.inside).length,key+' 可见节点数');
  }
  const initial=titles(frames.optics,'works');
  assert.ok(titles(frames['overview-zoom'],'works').length>titles(frames.overview,'works').length,
    '初始全景放大后书名数量未上升');
  assert.ok(['zoom-2','zoom-4'].some(k=>titles(frames[k],'works').some(t=>!initial.includes(t))),
    '放大两轮后仍没有新的书名');
  assert.ok(['zoom-2','zoom-4'].some(k=>frames[k].points.some(p=>p.selected&&p.subtitle==='1671/2')),
    '放大后没有辨认出光学书信日期');
  assert.notEqual(frames.orbit.camera.yaw,frames['newton-gravity'].camera.yaw);
}

async function run(output,size,journey){
  const dir=resolve(output,size);
  await mkdir(dir);
  const log={viewport:sizes[size],site:await hash(join(site,'index.html')),input:await hash(source),
    steps:[],errors:[],outcome:'running'};
  try{
    const git=(...args)=>execFileSync('git',args,{cwd:sw,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    log.revision=git('rev-parse','HEAD');
    log.sourceModified=Boolean(git('status','--porcelain','--','apps/web-react/src','packages'));
  }catch{/* source archive */}
  const root=await mkdtemp(join(tmpdir(),'mailuo-reader-'));
  const file=join(root,basename(source));
  let browser,server;
  try{
    await copyFile(source,file);
    server=await createProjectServer({root,site,token:randomUUID()});
    await new Promise((res,rej)=>server.on('error',rej).listen(0,'127.0.0.1',res));
    const executablePath=process.env.MAILUO_EDGE||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':null);
    browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{channel:'msedge'}),
      args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-blink-features=FileSystemAccessLocal']});
    log.version=browser.version();
    const page=await browser.newPage({viewport:log.viewport,locale:'zh-CN'});
    await journey(await openReader(page,'http://127.0.0.1:'+server.address().port,file,dir,log));
    assert.deepEqual(log.errors,[]);
    log.outcome='passed';
  }catch(err){log.outcome='failed';log.reason=err.message;throw err;}
  finally{
    await browser?.close();
    if(server?.listening)await new Promise(res=>server.close(res));
    log.unchanged={copy:await hash(file)===log.input,original:await hash(source)===log.input};
    if(!log.unchanged.copy||!log.unchanged.original)log.outcome='failed';
    await writeFile(join(dir,'steps.json'),JSON.stringify(log,null,2));
    assert.deepEqual(log.unchanged,{copy:true,original:true});
    await rm(root,{recursive:true,force:true});
  }
}

export async function runReader(journey){
  const [output,only]=process.argv.slice(2);
  if(!output||(only&&!Object.hasOwn(sizes,only)))throw Error('Specify an evidence directory and optionally wide, narrow or original');
  await mkdir(resolve(output),{recursive:true});
  for(const size of only?[only]:['wide','narrow']){
    try{await run(output,size,journey);console.log('PASS',size);}
    catch(err){console.error(size,err);process.exitCode=1;}
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await runReader(explore);
