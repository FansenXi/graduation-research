import fs from 'node:fs/promises';
import {FileBlob, PresentationFile} from 'file:///C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';
const root='D:/Grad/轨迹博弈研究/batches/G007_mathematical_model_20261105';
const p=await PresentationFile.importPptx(await FileBlob.load(`${root}/output/开题答辩_图解优化版.pptx`));
await fs.mkdir(`${root}/qa/slides`,{recursive:true});
for(let i=0;i<p.slides.items.length;i++){
 const blob=await p.slides.getItem(i).export({format:'png',scale:1});
 await fs.writeFile(`${root}/qa/slides/slide-${String(i+1).padStart(2,'0')}.png`,Buffer.from(await blob.arrayBuffer()));
}
const r=await p.inspect({kind:'slide,textbox,notes,table',maxChars:1000000});
await fs.writeFile(`${root}/qa/final_inspect.ndjson`,r.ndjson,'utf8');
console.log('rendered',p.slides.items.length,'slides');
