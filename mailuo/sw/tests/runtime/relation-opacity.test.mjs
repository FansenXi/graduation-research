import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:['apps/web-react/src/spatial/scene/relation-opacity.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {relationOpacity}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const background={authored:.85,hubOpacity:.13,endOpacity:.78,hubWeight:1,endWeight:1,visible:true,inFocusLayer:true,layerWeight:1,incident:false};
test('focus keeps background relations readable and direct relations stronger',()=>{
 const other=relationOpacity(background),incident=relationOpacity({...background,hubOpacity:.46,incident:true});
 assert.equal(other.line,.85*.44);assert.equal(other.caption,.85*.76);
 assert.ok(incident.line>other.line&&incident.caption>other.caption);
 assert.ok(incident.line<.85&&incident.caption<.85);
});
test('authored opacity, hidden endpoints, other layers and transitions retain their weight',()=>{
 assert.deepEqual(relationOpacity({...background,authored:0}),{line:0,caption:0});
 for(const input of [{visible:false},{inFocusLayer:false}])assert.deepEqual(relationOpacity({...background,...input}),{line:.85*.13,caption:.85*.13});
 const faded=relationOpacity({...background,hubOpacity:.026,endOpacity:.156,hubWeight:.2,endWeight:.2,layerWeight:.2});
 assert.ok(Math.abs(faded.caption-.85*.76*.2)<1e-10);
 const lower=relationOpacity({...background,authored:.2});assert.equal(lower.caption,.2*.76);
});
