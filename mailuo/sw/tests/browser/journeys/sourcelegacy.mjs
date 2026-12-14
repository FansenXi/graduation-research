import {run as sourceQueue} from './sourcequeue.mjs';

export async function run(ctx){
  await sourceQueue(ctx,{legacy:true});
}
