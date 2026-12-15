import type * as THREE from 'three';

type UploadBuffer = THREE.BufferAttribute | THREE.InterleavedBuffer;

// Compare the actual Float32 representation, including the sign of zero.
// NaNs always count as changed.
export function sameFloat32(current: number, next: number): boolean {
  const rounded = Math.fround(next);
  return current === rounded && (rounded !== 0 || 1 / current === 1 / rounded);
}

// Retain one bounded range, including updates from frames Three did not draw.
export function updateRange(buffer: UploadBuffer, first: number, last: number): void {
  if (last < 0) return;
  const stride = 'stride' in buffer ? buffer.stride : buffer.itemSize;
  let start = first * stride, end = (last + 1) * stride;
  for (const pending of buffer.updateRanges) {
    start = Math.min(start, pending.start);
    end = Math.max(end, pending.start + pending.count);
  }
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(start, end - start);
  buffer.needsUpdate = true;
}

export function clearUploadedRanges<T extends UploadBuffer>(buffer: T): T {
  // Three uploads the whole array on first allocation, but does not itself
  // clear update ranges in that path. Later uploads also invoke this callback.
  buffer.onUpload(() => buffer.clearUpdateRanges());
  return buffer;
}
