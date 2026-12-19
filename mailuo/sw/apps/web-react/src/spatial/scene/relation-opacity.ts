/** Keep relationships readable on the focus layer. The scene supplies a
 * transition/layer weight, or zero when depth attenuation must be retained.
 * Authored opacity scales both the line and caption floors. */
export function relationOpacity(base:number,authored:number,weight:number,incident:boolean,caption:boolean):number{
  const floor=caption ? (incident ? .9 : .76) : (incident ? .65 : .44);
  return Math.max(base,authored*Math.max(0,Math.min(1,weight))*floor);
}
