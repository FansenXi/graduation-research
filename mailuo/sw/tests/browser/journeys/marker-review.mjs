// node tests/browser/journeys/marker-review.mjs /path/to/sweep out.html
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const [root,output]=process.argv.slice(2);
const captures={};
for(const width of [1024,1440]){
  const folder=join(root,'everymarker-'+width);
  const result=JSON.parse(await readFile(join(folder,'steps.json'),'utf8'));
  assert.equal(result.outcome,'passed');
  assert.equal(result.width,width);
  const log=await readFile(folder+'.log','utf8');
  const nodes=log.split('\n').filter(line=>line.startsWith('点选 ')).map(line=>JSON.parse(line.slice(3)));
  assert.equal(new Set(nodes.map(node=>node.name)).size,52);
  assert.equal(nodes.length,52);
  assert.ok(nodes.every(node=>node.valid));
  const scenes=[];
  for(const [index,entry] of result.steps.slice(2,-1).entries()){
    const target=nodes[index-1];
    if(index)assert.ok(entry.action.includes('('+target.x+', '+target.y+')'));
    assert.match(entry.image,/^\d+\.png$/);
    const raw=await readFile(join(folder,entry.image));
    assert.equal(raw.readUInt32BE(16),width);
    assert.equal(raw.readUInt32BE(20),result.height);
    scenes.push({name:target?.name??'全部节点',x:target?.x,y:target?.y,
      image:'data:image/png;base64,'+raw.toString('base64')});
  }
  assert.equal(scenes.length,53);
  captures[width]={height:result.height,scenes};
}
assert.deepEqual(captures[1024].scenes.map(item=>item.name),captures[1440].scenes.map(item=>item.name));
const html=await readFile(new URL('./marker-review.html',import.meta.url),'utf8');
await writeFile(output,html.replace('/*CAPTURES*/',()=>JSON.stringify(captures).replaceAll('<','\\u003c')));
