/**
 * The browser snapshot checksum also covers its restorable editing session.
 * Generic CLI writers cannot validate that session or regenerate it after an
 * edit. Reserve all versions of the recognized format for the browser writer.
 * Unrelated opaque extensions with the same key remain ordinary V2 data.
 */
export function assertGenericWritePreservesSnapshot(workspace){
  const marker=workspace?.mailuoLocalSnapshot;
  if(marker&&typeof marker==='object'&&!Array.isArray(marker)&&marker.format==='mailuo-local-snapshot-session')
    throw Error('named snapshot cannot be written by the generic CLI; import and restore it in the browser');
}
