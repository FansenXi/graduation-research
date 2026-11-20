import {readFile} from 'node:fs/promises';
import {decodeProject} from './qa-depth-9b3f8f3/mailuo/sw/dist/project-files/src/index.js';
const project=await decodeProject(new Uint8Array(await readFile('./qa-depth-9b3f8f3/evidence/independent-depth.mlproj')));
console.log(JSON.stringify({records:project.workspace.records.map(r=>({id:r.id,name:r.fields.name})),relations:project.workspace.relations,view:project.workspace.views[0].authoredDisplay},null,2));
