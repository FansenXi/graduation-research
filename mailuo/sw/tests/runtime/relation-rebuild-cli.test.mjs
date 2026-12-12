import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

test('explicit rebuild publishes a validated new file only and rejects snapshots',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mailuo-relations-'));
  try{
    const input=join(dir,'input.json'),output=join(dir,'output.json');
    const command=fileURLToPath(new URL('../../tools/rebuild-relations.mjs',import.meta.url));
    const run=(out,seed='42')=>spawnSync(process.execPath,[command,input,out,'--seed',seed],{encoding:'utf8'});
    const workspace=JSON.parse(await readFile(new URL('../fixtures/record-fusion-independent-v3.json',import.meta.url),'utf8'));
    workspace.relations.push({...workspace.relations[0],id:'z-copy'});
    const source=JSON.stringify(workspace);
    await writeFile(input,source);
    assert.notEqual(run(input).status,0);
    assert.notEqual(run(output,'4294967296').status,0);
    const result=run(output);
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).assertions,workspace.relations.length);
    const saved=await readFile(output,'utf8');
    assert.equal(JSON.parse(saved).relations.length,workspace.relations.length-1);
    assert.notEqual(run(output,'99').status,0);
    assert.equal(await readFile(output,'utf8'),saved);
    assert.equal(await readFile(input,'utf8'),source);
    workspace.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session'};
    await writeFile(input,JSON.stringify(workspace));
    const blocked=join(dir,'snapshot.json');
    assert.notEqual(run(blocked).status,0);
    await assert.rejects(readFile(blocked),{code:'ENOENT'});
  }finally{await rm(dir,{recursive:true,force:true});}
});
