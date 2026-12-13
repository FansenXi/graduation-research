// A fused relation and two copies of each person. No authored travel.
import {fileURLToPath} from 'node:url';
import {compareInProject} from '../compare-in-project.mjs';

export const run=context=>compareInProject(context,{
  file:fileURLToPath(new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url)),
  first:'叶宁',other:'陈冬',layers:['通信','人物'],records:2,
  assertions:['通信','师生','共同研究'],roles:['老师 陈冬','学生 叶宁'],route:false,
});
