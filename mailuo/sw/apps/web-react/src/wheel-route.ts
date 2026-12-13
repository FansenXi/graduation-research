import type {CameraStateSnapshot} from './spatial/contracts.js';

export type WheelRouteDirection = 'enter' | 'exit';

export interface WheelReadingFrame {
  viewScope:string;
  displayId:string;
  direction:WheelRouteDirection;
  at:number;
  camera:CameraStateSnapshot;
}

// A burst of wheel events makes one history entry if it reaches a layer boundary.
// Only a settled view after a pause can replace the departure camera. Input events
// can be delayed by drawing a dense scene. Reduced motion settles in one frame,
// so also require a pause. Neither condition authorizes or delays navigation.
const WHEEL_HISTORY_PAUSE_MS=600;
export function wheelDeparture(previous:WheelReadingFrame|undefined,input:WheelReadingFrame,settled:boolean,
  priorLayerRatio?:number):WheelReadingFrame{
  // Spatial reading accumulates one layer step across pauses. Its start
  // camera must have exactly the same lifetime as the input magnification.
  // Free zoom uses the settled-camera pause rule above.
  const continuing=priorLayerRatio===undefined
    ?!settled||!!previous&&input.at-previous.at<WHEEL_HISTORY_PAUSE_MS
    :priorLayerRatio!==1;
  const continued=previous&&input.viewScope===previous.viewScope&&input.displayId===previous.displayId&&
    input.direction===previous.direction&&input.at>=previous.at&&continuing;
  return continued?{...input,camera:previous.camera}:input;
}
