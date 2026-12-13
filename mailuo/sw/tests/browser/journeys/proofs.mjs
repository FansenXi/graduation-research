import assert from 'node:assert/strict';
import {drawLayer} from './workshop.mjs';
import {archive,workshop,papers} from '../authoring/plan.mjs';
import {openInput,config} from '../authoring/files.mjs';

export async function run(ctx){
  const initial=await openInput(ctx);
  const current=await drawLayer(ctx,archive,workshop,papers);
  assert.deepEqual(current.relations,initial.relations);
  assert.deepEqual(config(current).relationDisplays,config(initial).relationDisplays);
  assert.deepEqual(config(current).nodeDisplays.slice(0,-12),config(initial).nodeDisplays);
}
