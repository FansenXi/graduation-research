import {useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import {DepthOfField, EffectComposer} from '@react-three/postprocessing';
import type {DepthOfFieldEffect} from 'postprocessing';
import type {CameraRigLike, QualitySettings} from '../contracts.js';
import {visualTokens} from '../visual-tokens.js';

/**
 * Enhanced (depth-buffer) depth-of-field pass for the full quality tier. The baseline tier is the
 * per-layer opacity weighting inside the node/edge shaders; this component is skipped entirely
 * when `quality.depthOfField` is false and never touches DOM UI.
 */
export function DepthEffects({quality, camera}:{quality:QualitySettings; camera:CameraRigLike}) {
  const effectRef = useRef<DepthOfFieldEffect | null>(null);
  const focus = useRef(Math.max(2, camera.getState().distance));
  const focusRange = visualTokens.depth.dofFocusRange;
  useFrame((_state, delta) => {
    if (!quality.depthOfField) return;
    const state = camera.getState();
    const distance = Math.hypot(
      state.position[0] - state.target[0],
      state.position[1] - state.target[1],
      state.position[2] - state.target[2],
    );
    const target = Math.max(2, Math.min(320, distance));
    // Frame-rate independent damping keeps the focal plane continuous when the camera moves
    // between the macro and research layers, and interruptible at any time.
    const alpha = 1 - Math.exp(-Math.min(.1, delta) * 1000 / 160);
    focus.current += (target - focus.current) * alpha;
    const effect = effectRef.current;
    if (effect) {
      const material = effect.cocMaterial as unknown as {focusDistance?: number; focusRange?: number};
      if (material) {
        material.focusDistance = focus.current;
        material.focusRange = focusRange;
      }
    }
  }, -900);
  if (!quality.depthOfField) return null;
  return <EffectComposer multisampling={0} enableNormalPass={false} depthBuffer>
    <DepthOfField ref={effectRef} focusDistance={focus.current} focalLength={focusRange} bokehScale={visualTokens.depth.dofBokehScale} height={480} />
  </EffectComposer>;
}
