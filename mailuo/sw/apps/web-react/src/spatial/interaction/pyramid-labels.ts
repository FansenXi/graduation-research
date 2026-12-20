import {titleCellWidth,titleLineHeight} from '../pyramid.js';
import {titleContainsDate} from '../../title-date.js';
import type {CameraStateSnapshot,LabelRecord} from '../contracts.js';
export {titleCellWidth};

/** Compare free magnification with this layer's resting camera. Travelling
 * down the stack alone should not reveal all the detail of a close-up. */
export function readingMagnification(stopDistance:number,camera:Pick<CameraStateSnapshot,'distance'|'extraZoom'>){
  return stopDistance/Math.max(camera.distance,.001)*(camera.extraZoom??1);
}

/** A local patch has twice as much room for type when both axes grow by
 * sqrt(2). This allowance is for landmarks. The trail and routes always
 * enter the collision pass, regardless of how much width remains. */
export function titleAllowance(width:number,peer:boolean,magnification:number,topicCapacity=0){
  const areaGain=magnification*magnification;
  return (peer?Math.max(width*.9,topicCapacity):width*.42)*areaGain;
}

/** Preserve dates as written, including uncertain dates and date ranges.
 * Avoid a second line when the exact date is already part of the title. */
export function readingDate(record:Pick<LabelRecord,'label'|'dateLabel'>,magnification:number,selected:boolean,peer:boolean){
  const date=record.dateLabel;
  if(!date||titleContainsDate(record.label,date))return;
  if(selected?magnification>=1.25:peer&&magnification>=1.7)return date;
}

/** Measure neighbour distance in caption-sized cells. A perspective plane
 * compresses several rows into the width of a single short title. Using
 * square pixels alone can hide both siblings in the reader's own row. */
export function peerDistance(dx:number,dy:number){
  return Math.hypot(dx,dy*titleCellWidth/titleLineHeight);
}
