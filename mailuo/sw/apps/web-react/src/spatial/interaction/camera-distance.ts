/** Both orbit input and layer transitions use this physical distance range.
 * Extra magnification at the near stop does not move the camera. */
export function cameraDistanceLimits(fitDistance:number){
  const fit=Math.max(1,fitDistance);
  return {min:Math.max(5,fit*.2),max:Math.max(6,fit*3.5)};
}
