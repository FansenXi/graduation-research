import {run as topicRecovery} from './topicreplay.mjs';

export async function run(ctx){
  await topicRecovery(ctx,{peerEdit:'remove'});
}
