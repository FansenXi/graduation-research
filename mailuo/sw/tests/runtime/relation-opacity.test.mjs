import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:['apps/web-react/src/spatial/scene/relation-opacity.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {relationOpacity}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const authored=.85,base=authored*.13;
test('focus keeps background relations readable and direct relations stronger',()=>{
 const line=relationOpacity(base,authored,1,false,false),caption=relationOpacity(base,authored,1,false,true);
 const incidentLine=relationOpacity(authored*.46,authored,1,true,false),incidentCaption=relationOpacity(authored*.46,authored,1,true,true);
 assert.equal(line,authored*.44);assert.equal(caption,authored*.76);
 assert.ok(incidentLine>line&&incidentCaption>caption);
 assert.ok(incidentLine<authored&&incidentCaption<authored);
});
test('authored opacity, hidden endpoints, other layers and transitions retain their weight',()=>{
 assert.equal(relationOpacity(0,0,1,false,true),0);
 assert.equal(relationOpacity(base,authored,0,false,false),base,'zero focus weight leaves the original depth attenuation');
 assert.ok(Math.abs(relationOpacity(authored*.026,authored,.2,false,true)-authored*.76*.2)<1e-10);
 assert.equal(relationOpacity(.2*.13,.2,1,false,true),.2*.76);
});
