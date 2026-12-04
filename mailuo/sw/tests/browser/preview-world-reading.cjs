'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');
const sw = process.cwd(), evidence = process.env.MAILUO_BROWSER_EVIDENCE;
const load = name => import(pathToFileURL(path.join(sw, name)).href);
const names = { A: '开卷', B: '事件', C: '材料' };
const labels = { a: '观测入口', blue: '光学线索', noise: '无关开卷项', b: '出版事件', b2: '观测信件', b3: '数值批注',
  c: '出版原信', c2: '光学原信', c3: '材料附录' };
const layout = [
  ['a', 'A', -35, 0], ['blue', 'A', 6, 30], ['noise', 'A', 62, -4],
  ['b', 'B', -17, -22], ['b2', 'B', 6, 30], ['b3', 'B', -30, 90],
  ['c', 'C', -28, -18], ['c2', 'C', 20, 7], ['c3', 'C', 45, -27],
];
const transitions = [['a','b'], ['blue','b2'], ['blue','b'], ['b','c'], ['b2','c2']];

async function fixture(codec) {
  const project = await codec.decodeProject(await codec.createEmptyProject('阅读图层'));
  const w = structuredClone(project.workspace), type = 'type:reading';
  w.schema.recordTypes.push({ id: type, version: 1, label: '记录', fields: [{ id: 'name', dataType: 'string' }] });
  w.schema.relationTypes.push({ id: 'related', version: 1, label: '史实关联', roles: { from: { min: 1, max: 1 }, to: { min: 1, max: 1 } }, fields: [] });
  w.records = layout.map(([id]) => ({ id, typeId: type, schemaVersion: 1, fields: { name: labels[id] } }));
  const rels = [['old-fact', 'A', 'blue', 'noise'], ['current-fact','B','b2','b3']];
  w.relations = rels.map(([id, , from, to]) => ({ id, typeId: 'related', schemaVersion: 1, roles: { from: [from], to: [to] }, fields: {} }));
  w.views = [{ id: 'reading', positions: {}, authoredDisplay: {
    format: 'mailuo-authored-display', version: 1,
    layers: Object.entries(names).map(([id,name]) => ({ id, name, visible: id !== 'C',
      mailuoLayerDepth: { format: 'mailuo-authored-layer-depth', version: 1, depth: id === 'C' ? 4 : 0 } })),
    nodeDisplays: [
      ...layout.map(([id, layerId, x, y]) => ({ id: 'd-'+id, entityId: id, layerId, position: { x, y }, fixed: true })),
      { id:'d-blue-other', entityId:'blue', layerId:'A', position:{x:-24,y:50}, fixed:true },
    ],
    relationDisplays: rels.map(([id,layerId,from,to]) => ({ id: 'rel-'+id, relationId: id, layerId,
      branches: [['from',from],['to',to]].map(([role,participantId]) => ({ id: 'branch-'+role, role, participantId, nodeDisplayId: 'd-'+participantId })) })),
    transitions: [
      ...transitions.map(([from,to]) => ({ id: 'reading-'+from+'-'+to, upperNodeDisplayId: 'd-'+from, lowerNodeDisplayId: 'd-'+to })),
      { id:'reading-blue-other-b', upperNodeDisplayId:'d-blue-other', lowerNodeDisplayId:'d-b' },
    ],
  } }];
  return codec.encodeProject(await codec.replaceProjectWorkspace(project, new TextEncoder().encode(JSON.stringify(w))));
}
async function run() {
  const codec = await load('dist/project-files/src/index.js');
  const { LocalProjectAuthority } = await load('tools/local-project-authority.mjs');
  const { createProjectServer } = await load('tools/local-project-server.mjs');
  const { createNodeWorkspaceHistoryStore } = await load('tools/workspace-history-node-store.mjs');
  if (evidence) await fs.mkdir(evidence, { recursive: true });
  const root = await fs.mkdtemp(path.join(evidence || os.tmpdir(),'reading-'));
  const ordinary = process.env.MAILUO_TEST_NORMAL_MOTION === '1';
  const bytes = await fixture(codec);
  const {workspace} = await codec.decodeProject(bytes);
  const view = workspace.views[0], display = view.authoredDisplay;
  if (evidence) await fs.writeFile(path.join(evidence,'source.mlproj'),bytes);
  const session = await new LocalProjectAuthority(root).open(bytes);
  const store = createNodeWorkspaceHistoryStore(path.join(root,session.sessionId,'history'));
  const read = async () => (await store.inspect()).record.serialized, before = await read();
  const server = await createProjectServer({ root, site: process.env.MAILUO_TEST_SITE || path.join(sw,'apps/web-react/dist'), token: randomBytes(32).toString('hex') });
  await new Promise(r => server.listen(0,'127.0.0.1',r));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.MAILUO_EDGE ? {executablePath:process.env.MAILUO_EDGE} : {channel:'msedge'}),
      args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
    const width = Number(process.env.MAILUO_TEST_WIDTH || 1440);
    const page = await browser.newPage({
      viewport: {width, height:width <= 1024 ? 768 : 900}, locale:'zh-CN', reducedMotion:ordinary?'no-preference':'reduce',
    });
    const canvas = page.locator('.spatial-canvas-host canvas').first();
    const button = name => page.getByRole('button',{name,exact:true});
    const side = page.getByRole('region',{name:'选中节点操作'});
    const ready = () => page.waitForFunction(() => window.__spatialDebug?.ready && !window.__spatialDebug.snapshot().animating);
    async function snapshot() {
      return page.evaluate(() => {
        const debug=window.__spatialDebug, diagnosis=debug.diagnose(), state=debug.snapshot();
        const viewport=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
        return {camera:state.camera,selected:state.selectedId,nodes:diagnosis.nodes,
          links:diagnosis.readingLinks??[],readingLayer:diagnosis.readingLayerId,subject:diagnosis.readingSubjectRenderId,
          renderedEdges:state.visibleEdges,viewport:{width:viewport.width,height:viewport.height},
          proxyCount:document.querySelectorAll('.reading-presence-overlay,.reading-presence-marker').length,
          hud:document.querySelector('[aria-label=当前图层] strong')?.textContent,errors:debug.errors};
      });
    }
    function screenVisible(state,node){
      return node.screen.inFront && node.screen.x>=0 && node.screen.y>=0
        && node.screen.x<state.viewport.width && node.screen.y<state.viewport.height;
    }
    const renderId=id=>JSON.stringify(['node-display',view.id,id]);
    const displays = new Map(display.nodeDisplays.map(node=>[node.id,node]));
    function directlyLinked(id) {
      return [...new Set(display.transitions.flatMap(({upperNodeDisplayId,lowerNodeDisplayId})=>
        upperNodeDisplayId===id?[lowerNodeDisplayId]:lowerNodeDisplayId===id?[upperNodeDisplayId]:[]))];
    }
    function assertWorld(s,id) {
      const saved=displays.get(id);
      assert.equal(s.subject,renderId(id),'reading subject');
      assert.equal(s.readingLayer,saved.layerId,'reading layer');
      assert.equal(s.selected,saved.entityId,'record selection');
      assert.equal(s.hud,display.layers.find(layer=>layer.id===saved.layerId).name,'HUD should name only the current layer');
      assert.equal(s.proxyCount,0,'the original scene nodes provide link endpoints');
      const source=s.nodes.find(n=>n.renderId===s.subject);
      assert(source?.frame?.visible && screenVisible(s,source),'subject is visible on the canvas');
      const direct=directlyLinked(id), rows=new Map(s.nodes.map(n=>[n.renderId,n]));
      const currentIndex=display.layers.findIndex(l=>l.id===saved.layerId);
      const nearest=display.layers.filter((l,i)=>Math.abs(i-currentIndex)<=1);
      for(const actual of display.nodeDisplays.filter(n=>nearest.some(l=>l.id===n.layerId))){
        const frame=rows.get(renderId(actual.id));
        assert(frame?.frame?.visible,'full adjacent layer missing '+actual.id);
        assert.equal(frame.frame.position[2],display.layers.find(l=>l.id===actual.layerId).mailuoLayerDepth.depth);
        if(actual.position){
          const [x,y]=frame.frame.position;
          assert(Math.abs(x-actual.position.x*.01)<1e-4 && Math.abs(y+actual.position.y*.01)<1e-4,'authored XY changed '+actual.id);
        }
        if(actual.layerId!==saved.layerId&&!direct.includes(actual.id)){
          assert(frame.frame.opacity>0 && frame.frame.opacity<source.frame.opacity*.65,'background opacity '+actual.id);
        }
      }
      const near=(a,b)=>Math.hypot(...a.map((x,k)=>x-b[k]))<1e-4;
      const drawn = direct.filter(t=>{
        const dest=rows.get(renderId(t));
        assert(dest?.frame?.visible,'missing direct target '+t);
        return !near(source.frame.position,dest.frame.position);
      });
      assert.deepEqual(s.links.map(e=>e.toRenderId).sort(),drawn.map(renderId).sort(),'direct concrete targets');
      for(const link of s.links){
        assert.equal(link.fromRenderId,s.subject);
        assert(near(link.from,source.frame.position),'mismatched subject endpoint');
        assert(near(link.to,rows.get(link.toRenderId).frame.position),'mismatched target endpoint');
      }
      assert.deepEqual(s.errors,[]);
    }
    async function capture(name,id) {
      await ready();
      await page.waitForTimeout(400);
      const s=await snapshot();
      if(evidence){
        await fs.writeFile(path.join(evidence,name+'.json'),JSON.stringify(s,null,2));
        await page.screenshot({path:path.join(evidence,name+'.png')});
      }
      if(id)assertWorld(s,id);
      return s;
    }
    function sameCamera(a,b){
      for(const field of ['position','target']){
        assert(a.camera[field].every((v,i)=>Math.abs(v-b.camera[field][i])<.002),'camera changed '+field);
      }
    }
    async function selectOnCanvas(id){
      const s=await snapshot(), n=s.nodes.find(x=>x.renderId===renderId(id)),box=await canvas.boundingBox();
      assert(n?.frame?.visible&&screenVisible(s,n),'cannot click '+id);
      await page.mouse.click(box.x+n.screen.x,box.y+n.screen.y);
      await waitSelected(id);
    }
    const waitSelected=id=>page.waitForFunction(want=>window.__spatialDebug.diagnose().readingSubjectRenderId===want,renderId(id));
    async function follow(pattern,id){
      await side.getByRole('button',{name:pattern,exact:typeof pattern==='string'}).click();
      await waitSelected(id);
    }
    async function wheel(direction,id){
      const box=await canvas.boundingBox();
      await page.mouse.move(box.x+box.width*.55,box.y+box.height*.5);
      for(let i=0;i<6;i++){
        await page.mouse.wheel(0,direction*140);await page.waitForTimeout(140);
        if((await snapshot()).subject===renderId(id))break;
      }
      await waitSelected(id);
    }
    async function back(id){
      await button('返回上一视点').click();await waitSelected(id);await ready();
    }
    await page.goto('http://127.0.0.1:'+server.address().port+'/?project-session='+session.sessionId);
    await canvas.waitFor();await ready();
    const edit=await capture('00-authoring');
    assert.equal(edit.readingLayer,null);
    const authorNodes=edit.nodes.filter(n=>n.kind==='record').map(n=>n.renderId).sort();
    await button('预览').click();
    await selectOnCanvas('d-a');await capture('01-open','d-a');
    await wheel(-1,'d-b');const middle=await capture('02-current','d-b');
    await follow('前往 材料 · 出版原信','d-c');await capture('03-deep','d-c');
    await back('d-b');const returned=await capture('04-back','d-b');sameCamera(middle,returned);
    await selectOnCanvas('d-b2');const second=await capture('05-reselect','d-b2');sameCamera(returned,second);
    const box=await canvas.boundingBox(), x=box.x+box.width*.6,y=box.y+box.height*.8;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+28,y-10,{steps:9});await page.mouse.up();
    const changed=await capture('06-pan','d-b2');
    assert(Math.abs(changed.camera.target[0]-second.camera.target[0])>.0001,'camera should actually pan');
    await selectOnCanvas('d-b3');await capture('07-no-route','d-b3');
    await page.mouse.wheel(0,100);await page.waitForTimeout(300);await capture('08-no-route-zoom','d-b3');
    await button('返回编辑').click();
    const edited=await capture('09-exit');
    assert.equal(edited.readingLayer,null);
    assert.equal(edited.links.length,0);
    assert.deepEqual(edited.nodes.filter(n=>n.kind==='record').map(n=>n.renderId).sort(),authorNodes);
    sameCamera(edit,edited);
    assert.equal(await read(),before,'read-only navigation modified the persisted history');
    console.log('PASS actual world frames, direct endpoint identity, full neighbouring layers, selection, Back, unchanged history');

  } finally {
    if(browser)await browser.close();
    server.closeAllConnections();
    await new Promise(r=>server.close(r));
    if(!evidence)await fs.rm(root,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
