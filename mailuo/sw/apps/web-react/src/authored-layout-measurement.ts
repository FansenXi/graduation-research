import type {LayoutLabels} from '../../../packages/spatial-engine/src/index.js';
import {authoredRelationLabelFont,visualTokens} from './spatial/visual-tokens';

const MAX_LABEL_WIDTH=180;
let canvas:HTMLCanvasElement|null=null;
let context:CanvasRenderingContext2D|null=null;

function measurable():CanvasRenderingContext2D|undefined{
  try{
    if(!canvas){canvas=document.createElement('canvas');context=canvas.getContext('2d');}
    return context??undefined;
  }catch{return undefined;}
}

/**
 * Replace the layout engine's reference widths with actual browser text metrics for the same font
 * family and 100% reading scale used by the label layer. Heights and the second-line allowance stay
 * deterministic because the layout key must not depend on the current camera or selection.
 */
export function measureAuthoredLayoutLabels(labels:LayoutLabels):LayoutLabels{
  const ctx=measurable();
  if(!ctx)return labels;
  for(const label of labels.nodes.values()){
    ctx.font=`13px ${visualTokens.typography.family}`;
    const measured=Math.min(ctx.measureText(label.text).width+7,MAX_LABEL_WIDTH);
    label.width=Math.max(12,Math.min(Math.max(measured,label.width),MAX_LABEL_WIDTH));
    label.height=Math.max(label.height,13*1.25);
  }
  for(const label of labels.edges.values()){
    ctx.font=authoredRelationLabelFont;
    label.width=Math.max(12,Math.min(ctx.measureText(label.text).width+6,MAX_LABEL_WIDTH));
  }
  return labels;
}
