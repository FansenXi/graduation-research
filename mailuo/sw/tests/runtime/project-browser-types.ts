import {browserProjectFileTarget} from '../../packages/project-files/src/index.js';
declare const handle:FileSystemFileHandle;
declare const database:IDBDatabase;
browserProjectFileTarget(handle,database);
