// Same record in two layers, one explicit route. The other pair is historical.
import {fileURLToPath} from 'node:url';
import {compareInProject} from '../compare-in-project.mjs';

export const run=context=>compareInProject(context,{
  file:fileURLToPath(new URL('../../../../案例项目/克虏伯与满德商行_书页案例.mlproj',import.meta.url)),
  first:'克虏伯公司',other:'满德商行',layers:['对华贸易','仿制与交流'],records:4,
  assertions:['授予总代理权'],roles:['授予者 克虏伯公司','总代理 满德商行'],route:true,
});
