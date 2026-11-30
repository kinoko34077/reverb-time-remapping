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
