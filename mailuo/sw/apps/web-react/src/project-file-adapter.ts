import type {BrowserProjectHandle} from '../../../packages/project-files/src/index.js';

/** A browser capability. Only the browser that obtained permission can write the selected file. */
export interface ProjectPickerHandle extends BrowserProjectHandle {
  getFile(): Promise<File>;
  requestPermission?(options: {mode: 'readwrite'}): Promise<PermissionState>;
}
