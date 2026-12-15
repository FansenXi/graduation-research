import {parentPort,workerData} from 'node:worker_threads';
import {coldProjectListings} from './project-directory.mjs';
parentPort.postMessage(await coldProjectListings(workerData.root,workerData.ids));
