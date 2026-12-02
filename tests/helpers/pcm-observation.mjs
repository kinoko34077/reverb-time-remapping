// Test observation only: measure exactly the requested stereo audio-clock
// interval. Never treat a gap, duplicate frame or nonfinite PCM as silence.
export function observeStereoInterval(blocks,start,frames){
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(frames)||frames<1)
    throw RangeError("invalid observation interval");
  const end=start+frames;
  let cursor=start,sum=0,peak=0;
  const ordered=blocks.slice().sort((a,b)=>a.startFrame-b.startFrame);
  for(const block of ordered){
    const {startFrame,channels}=block;
    const n=channels[0]?.length??0;
    const lo=Math.max(0,start-startFrame),hi=Math.min(n,end-startFrame);
    if(hi<=lo)continue;
    if(channels.length!==2||channels[1].length!==n)throw Error("stereo PCM required");
    const absolute=startFrame+lo;
    if(absolute!==cursor)throw Error("noncontiguous output PCM: expected "+cursor+", observed "+absolute+
      ", interval "+start+".."+end+", block "+startFrame+" length "+n);
    for(let i=lo;i<hi;i++)for(const ch of channels){
      const sample=ch[i];if(!Number.isFinite(sample))throw Error("nonfinite output PCM");
      sum+=sample*sample;peak=Math.max(peak,Math.abs(sample));
    }
    cursor=startFrame+hi;
  }
  if(cursor!==end)throw Error("incomplete output PCM: "+(cursor-start)+"/"+frames);
  return {frames,sum,peak};
}

// A native, scheduled PCM marker is a separate measurement channel, not
// audition data. Its sample values encode the absolute frame independently
// of AudioWorkletGlobalScope.currentFrame (which Chromium can leave stale).
export const PCM_CLOCK_SCALE=1048576;
export function decodeClockedBlock(block,markerFrame){
  const {startFrame:reportedFrame,channels}=block;
  const n=channels[0]?.length??0;
  if(!Number.isSafeInteger(markerFrame)||!Number.isSafeInteger(reportedFrame)||
    markerFrame<0||reportedFrame<0||channels.length!==3||!n||!channels.every(c=>c instanceof Float32Array&&c.length===n))
    throw Error("invalid clocked PCM block");
  const marker=channels[2],index=marker[0]*PCM_CLOCK_SCALE-1;
  if(!Number.isSafeInteger(index)||index<0||
    !marker.every((v,i)=>v*PCM_CLOCK_SCALE===index+i+1))
    throw Error("noncontiguous native sample clock");
  const startFrame=markerFrame+index;
  if(!Number.isSafeInteger(startFrame)||reportedFrame>startFrame||(startFrame-reportedFrame)%n!==0)
    throw Error("native sample clock and reported render clock disagree");
  return {startFrame,reportedFrame,channels:channels.slice(0,2)};
}

// Render receipts and progress are generated in the source worklet, whose
// reported clock can also be stale. Accept only a label associated with one
// actual block, confirmed by a subsequent advancing label. Two independent
// anchors must identify exactly the same requested source passage.
export function resolveClockedObservationStart(blocks,anchors,{rate,sourceRate,windowStart,latency}){
  if(blocks.length<2)return null;
  const byLabel=new Map();
  for(const b of blocks){
    const n=b.channels[0].length;
    for(const [edge,label] of [["start",b.reportedFrame],["end",b.reportedFrame+n]]){
      const key=edge+":"+label,prior=byLabel.get(key);
      byLabel.set(key,prior===undefined?b:null);
    }
  }
  const confirmed=new Map(),last=blocks.at(-1);
  for(const anchor of anchors){
    const block=byLabel.get(anchor.edge+":"+anchor.frame);
    if(!block||block.startFrame!==block.reportedFrame||last.reportedFrame<=block.reportedFrame)continue;
    const actualFrame=block.startFrame+(anchor.edge==="end"?block.channels[0].length:0);
    const start=actualFrame+Math.round((windowStart-anchor.sourceFrame)*rate/sourceRate)+latency;
    if(confirmed.has(block.startFrame)&&confirmed.get(block.startFrame)!==start)
      throw Error("independent source clock anchors disagree");
    confirmed.set(block.startFrame,start);
  }
  const starts=[...confirmed.values()];
  if(starts.length<2)return null;
  if(starts.some(v=>v!==starts[0]))throw Error("independent source clock anchors disagree");
  return starts[0];
}
