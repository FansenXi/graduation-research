// Installed only by the opt-in browser acceptance runner. Keep timestamps,
// never the target, key, field value or event object. Reporting can be delayed
// until another step, especially for a held pointer.
export function installInteractionTiming(){
  const supported=globalThis.PerformanceObserver?.supportedEntryTypes.includes('event')??false;
  const entries=[],markers=[];
  const triggers=new Set(['pointerdown','pointermove','pointerup','click','keydown','input']);
  let next=0,observer;
  function collect(records){
    for(const {name,startTime,duration,processingStart,processingEnd,interactionId} of records){
      // Keep all participants of a grouped interaction. Hover and enter/leave
      // events outside interactions can outnumber the edits by two orders of magnitude.
      if(!interactionId&&!triggers.has(name))continue;
      entries.push({name,startTime,duration,processingStart,processingEnd,interactionId:interactionId??0});
    }
  }
  if(supported){
    observer=new PerformanceObserver(list=>collect(list.getEntries()));
    observer.observe({type:'event',durationThreshold:16,buffered:true});
  }
  const origin=performance.timeOrigin;
  globalThis.__journeyTiming={
    mark(event){
      if(!event.isTrusted)return;
      const id=origin+'/'+(++next);
      markers.push({id,name:event.type,startTime:event.timeStamp});
      return id;
    },
    drain(){
      if(observer)collect(observer.takeRecords());
      return {origin,supported,markers:markers.splice(0),entries:entries.splice(0)};
    },
  };
}

// Event Timing rounds duration to 8 ms. A reported 48 ms can be on either
// side of 50 ms. Events below the reporting threshold can also be absent.
function classify(duration){
  if(duration+4<=50)return 'within';
  if(duration-4>50)return 'over';
  return 'boundary';
}

export function interactionReport(batches){
  const documents=new Map(),samples=[];
  for(const {origin,supported,entries,markers} of batches){
    if(!documents.has(origin))documents.set(origin,{origin,supported,entries:[],markers:[]});
    const doc=documents.get(origin);
    doc.entries.push(...entries);
    doc.markers.push(...markers);
  }
  for(const doc of documents.values()){
    const longest=new Map();
    for(const {interactionId,duration} of doc.entries){
      if(interactionId)longest.set(interactionId,Math.max(longest.get(interactionId)??0,duration));
    }
    for(const marker of doc.markers){
      const matches=doc.entries.filter(e=>e.name===marker.name&&e.startTime===marker.startTime);
      if(matches.length!==1){
        const status=!doc.supported?'unsupported':matches.length?'ambiguous':'unreported';
        samples.push({...marker,status});
        continue;
      }
      const [{startTime,processingStart,processingEnd,duration,interactionId}]=matches;
      const group=longest.get(interactionId);
      samples.push({...marker,status:'observed',inputDelayMs:processingStart-startTime,
        processingMs:processingEnd-processingStart,eventMs:duration,eventBand:classify(duration),
        interactionId,interactionMs:group??null,interactionBand:group===undefined?null:classify(group)});
    }
  }
  return {durationThresholdMs:16,roundingMs:8,documents:[...documents.values()],samples};
}
