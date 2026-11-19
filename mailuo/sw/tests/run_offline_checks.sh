#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tsc -p tsconfig.build.json
node tests/runtime/core.test.mjs
node tests/runtime/strict_extended.test.mjs
node tests/runtime/v05_completion.test.mjs
node tests/runtime/layout_gesture_plugin.test.mjs
python3 -m unittest discover -s tests -p 'test_*.py' -v
python3 tools/pack_editor.py audit --pack domain-packs/history-of-science
node tests/runtime/performance.test.mjs
TSC_BIN=$(readlink -f "$(command -v tsc)")
export TSC_LIB=$(dirname "$(dirname "$TSC_BIN")")/lib/typescript.js
node --input-type=module <<'JS'
const ts=(await import(process.env.TSC_LIB)).default;
import fs from 'node:fs';
for(const file of ['apps/web-react/src/App.tsx','apps/web-react/src/workspace.ts']){
  const result=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,reportDiagnostics:true,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
  if(result.diagnostics?.length)throw Error(`${file}: ${result.diagnostics.map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')).join('; ')}`);
}
console.log('React source TSX syntax: PASS (not a full build)');
JS
