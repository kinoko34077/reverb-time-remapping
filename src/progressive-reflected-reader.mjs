/**
 * Bounded ping-pong view over a random-access PCM reader.
 * Reads only requested source windows and never materializes the loop.
 */
export function createProgressiveReflectedPCMReader({source,startFrame=0,endFrame=source?.sourceFrames}={}){
  const A=startFrame,B=endFrame;
  if(!source||typeof source.read!=="function"||
     !Number.isSafeInteger(source.sourceFrames)||source.sourceFrames<1||
     !Number.isInteger(source.channelCount)||source.channelCount<1||source.channelCount>2||
     !Number.isSafeInteger(A)||!Number.isSafeInteger(B)||A<0||A>=B||B>source.sourceFrames)
    throw RangeError("invalid progressive reflected PCM source interval");
  const span=B-A-1,period=span===0?1:2*span;
  if(!Number.isSafeInteger(period))throw RangeError("progressive reflected PCM period is too large");
  const toSourceFrame=frame=>{
    if(!Number.isFinite(frame)||frame<0||frame>period)throw RangeError("invalid virtual frame");
    const p=frame%period;
    return A+(span===0?0:Math.min(p,period-p));
  };
  const toVirtualFrame=(frame,{returning=false}={})=>{
    if(!Number.isFinite(frame)||frame<A||frame>B-1||typeof returning!=="boolean")
      throw RangeError("invalid original frame");
    const p=frame-A;
    return returning&&p>0?period-p:p;
  };
  const isReturning=frame=>{
    if(!Number.isFinite(frame)||frame<0||frame>period)throw RangeError("invalid virtual frame");
    return span>0&&(frame%period)>span;
  };
  async function read(start,count,options){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(count)||start<0||count<1||
       count>period-start)throw RangeError("invalid virtual read range");
    const output=Array.from({length:source.channelCount},()=>new Float32Array(count));
    let written=0;
    while(written<count){
      const virtual=start+written,p=virtual%period,ascending=p<span;
      const run=Math.min(count-written,ascending?span-p+1:period-p+1);
      const first=toSourceFrame(virtual),last=toSourceFrame(virtual+run-1);
      const sourceStart=Math.min(first,last),range=await source.read(sourceStart,run,options);
      if(range?.startFrame!==sourceStart||!Array.isArray(range.channels)||
         range.channels.length!==source.channelCount||
         !range.channels.every(channel=>channel instanceof Float32Array&&channel.length===run))
        throw Error("progressive PCM source returned an invalid reflected range");
      for(let channel=0;channel<source.channelCount;channel++){
        const input=range.channels[channel],target=output[channel];
        for(let i=0;i<run;i++)target[written+i]=input[ascending?i:run-1-i];
      }
      written+=run;
    }
    return {startFrame:start,channels:output};
  }
  return Object.freeze({sourceFrames:period,channelCount:source.channelCount,startFrame:A,endFrame:B,
    toSourceFrame,toVirtualFrame,isReturning,read});
}
