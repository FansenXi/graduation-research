// App feedback comes from the journey's observable state on a frame callback.
// Report the browser's rounded Event Timing separately from that estimate.
const limits=['within','boundary','over'];
const responseFiles=['edge-response','timings','field','activity-timings','samples','editresponse','drag'];
export function timingFile(files){
  const name=responseFiles.find(name=>files.includes(name+'.json'));
  return name?name+'.json':undefined;
}
function total(rows,read){
  const values=rows.map(read).filter(value=>Number.isFinite(value)&&value>=0).sort((a,b)=>a-b);
  const n=values.length;
  return {measured:n,missing:rows.length-n,within50:values.filter(x=>x<=50).length,
    median:n?(values[Math.floor((n-1)/2)]+values[Math.floor(n/2)])/2:null,
    p95:n?values[Math.ceil(n*.95)-1]:null,max:n?values[n-1]:null};
}
function bands(rows,read){
  const counts={within:0,boundary:0,over:0,unknown:0};
  for(const row of rows){
    const band=read(row);
    counts[limits.includes(band)?band:'unknown']++;
  }
  return counts;
}
function decode(file,s){
  switch(file){
    case 'timings.json':
      return {group:'create',feedbackMs:s.eventToFeedbackMs,readyMs:
        Number.isFinite(s.dispatchMs)&&Number.isFinite(s.settledMs)?s.dispatchMs+s.settledMs:null};
    case 'field.json':return {group:'held',feedbackMs:s.frameMs,readyMs:null};
    case 'drag.json':return {group:'drag',feedbackMs:s.metrics?.firstMotionMs,readyMs:s.metrics?.releaseToTargetMs};
    case 'editresponse.json':return {group:'main',feedbackMs:s.feedbackMs,readyMs:s.canvasFrameMs};
    case 'samples.json':return {group:'main',feedbackMs:s.firstFeedbackMs,readyMs:s.readyMs};
    case 'activity-timings.json':return {group:'main',feedbackMs:s.feedbackMs,readyMs:s.completeMs};
    default:return {group:'main',feedbackMs:s.feedback?.ms,readyMs:s.resultMs};
  }
}
export function readSamples(journey,file,data,timing){
  const inputs=Array.isArray(data)?data:data.samples??data.inputs;
  if(!Array.isArray(inputs))throw new Error('Missing response samples for '+journey);
  const byId=new Map();
  for(const entry of timing?.samples??[]){
    if(!entry.id||byId.has(entry.id))throw new Error('Missing or duplicate event identifier in '+journey);
    byId.set(entry.id,entry);
  }
  const used=new Set();
  return inputs.map((sample,index)=>{
    const id=(file==='drag.json'?sample.trace?.release:sample)?.eventMarker;
    if(id&&used.has(id))throw new Error('Reused event identifier in '+journey);
    if(id)used.add(id);
    const event=byId.get(id);
    return {journey,index:index+1,action:sample.name??sample.title??null,
      ...decode(file,sample),eventId:id??null,observed:event?.status??'missing',
      eventBand:event?.eventBand??null,interactionBand:event?.interactionBand??null,
      eventMs:event?.eventMs??null,interactionMs:event?.interactionMs??null,
      releaseToCompleteMs:sample.releaseToCompleteMs??null,matched:!!event};
  });
}
export function responseStats(inputs){
  function details(rows){
    return {count:rows.length,linked:rows.filter(s=>s.matched).length,
      feedbackMs:total(rows,s=>s.feedbackMs),readyMs:total(rows,s=>s.readyMs),
      trigger:bands(rows,s=>s.eventBand),interaction:bands(rows,s=>s.interactionBand)};
  }
  function groups(key){
    const parts=new Map();
    for(const row of inputs){
      const k=row[key];
      if(!parts.has(k))parts.set(k,[]);
      parts.get(k).push(row);
    }
    return Object.fromEntries([...parts].map(([k,v])=>[k,details(v)]));
  }
  return {groups:groups('group'),journeys:groups('journey')};
}
