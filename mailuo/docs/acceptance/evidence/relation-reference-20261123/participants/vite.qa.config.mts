import base from '../../apps/web-react/vite.config.ts';
import { mergeConfig } from 'vite';
export default async (...args) => mergeConfig(await base(...args), {cacheDir: 'D:/Grad/mailuo/_work/qa-relation-participants-d0fe478/mailuo/sw/evidence/independent-participants/vite-cache'});
