import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({entryPoints:['apps/web-react/src/spatial/scene/line-buffers.ts'],
  bundle:true,platform:'node',format:'esm',write:false});
const {LineBuffers}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

for(const [channels,dashed] of [[3,false],[3,true],[4,false]]){
  test('line storage keeps GPU attributes until a size change and publishes only live vertices '+channels+'/'+dashed,()=>{
    const field=new LineBuffers(channels,dashed);
    const {geometry}=field;
    const draw=n=>{field.reserve(n);field.publish(n);assert.equal(geometry.drawRange.count,n);};
    draw(0);draw(32);
    const old=geometry.attributes.position;
    assert.equal(old.array,field.positions);
    assert.equal(geometry.attributes.color.array,field.colors);
    assert.equal(geometry.attributes.color.itemSize,channels);
    assert.equal(!!geometry.attributes.lineDistance,dashed);
    if(dashed)assert.equal(geometry.attributes.lineDistance.array,field.distances);
    const released=[];
    geometry.addEventListener('dispose',()=>released.push(geometry.attributes.position));
    draw(40);draw(4);
    assert.equal(geometry.attributes.position,old);
    assert.deepEqual(released,[]);
    for(const a of Object.values(geometry.attributes)){
      assert.deepEqual(a.updateRanges,[{start:0,count:4*a.itemSize}]);
    }
    draw(1600);
    const large=geometry.attributes.position;
    assert.notEqual(old,large);
    assert.ok(large.count>=1600);
    draw(1500);
    assert.equal(large,geometry.attributes.position);
    draw(32);
    assert.ok(geometry.attributes.position.count<large.count);
    assert.deepEqual(released,[old,large]);
    draw(0);assert.equal(geometry.drawRange.count,0);
  });
}
