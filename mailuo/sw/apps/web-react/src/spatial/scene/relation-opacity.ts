/** Keep visible relationships readable while a node is in focus. The focus
 * layer and transition weight are supplied by the scene; other layers keep
 * their original depth and optical attenuation. Authored opacity still scales
 * both the line and its caption. */
export function relationOpacity(input:{authored:number;hubOpacity:number;endOpacity:number;hubWeight:number;endWeight:number;
  visible:boolean;inFocusLayer:boolean;layerWeight:number;incident:boolean}):{line:number;caption:number}{
  const base=input.authored*Math.max(0,Math.min(1,input.hubOpacity,input.endOpacity));
  if(!input.visible||!input.inFocusLayer||input.authored<=0)return {line:base,caption:base};
  const weight=Math.max(0,Math.min(1,input.hubWeight,input.endWeight,input.layerWeight));
  return {line:Math.max(base,input.authored*weight*(input.incident?.65:.44)),
    caption:Math.max(base,input.authored*weight*(input.incident?.9:.76))};
}
