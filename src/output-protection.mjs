// RTR playback policy, measured in Plan B BB03 / PR64. Use the
// platform compressor rather than reimplement generic DSP. No per-IR gain.
// The quiet trim compensates the native compressor's automatic makeup,
// not programme loudness. Final guard remains a last-resort peak boundary.
export const PREVIEW_LEVEL=Object.freeze({applied:1,ceiling:.9,strategy:"shared-output-protection"});
export const PREVIEW_PROTECTION=Object.freeze({
  threshold:-3,knee:0,ratio:12,attack:.003,release:.12,
  quietTrim:1/1.2091864,measuredLatencySeconds:.006
});
export function createPreviewOutputProtection(ctx){
  const comp=ctx.createDynamicsCompressor(),trim=ctx.createGain(),guard=ctx.createWaveShaper();
  for(const key of ["threshold","knee","ratio","attack","release"])comp[key].value=PREVIEW_PROTECTION[key];
  trim.gain.value=PREVIEW_PROTECTION.quietTrim;
  const ceiling=PREVIEW_LEVEL.ceiling;
  guard.curve=Float32Array.from({length:2049},(_,i)=>Math.max(-ceiling,Math.min(ceiling,i/1024-1)));
  comp.connect(trim);trim.connect(guard);
  let disposed=false;
  return {input:comp,preGuard:trim,output:guard,dispose(){
    if(disposed)return;disposed=true;
    comp.disconnect();trim.disconnect();guard.disconnect();
  }};
}

// The audition output is one lifetime: master, final protection and the
// actual post-protection observation. Route-local branch taps borrow its
// silent sink, but own and release their own connections.
export function createPreviewOutputStage(ctx,{destination=ctx.destination,createAnalyser=()=>ctx.createAnalyser()}={}){
  const protection=createPreviewOutputProtection(ctx),volume=ctx.createGain(),analysisMute=ctx.createGain();
  volume.gain.value=1;volume.connect(protection.input);if(destination)protection.output.connect(destination);
  analysisMute.gain.value=0;analysisMute.connect(ctx.destination);
  function tap(inputs){
    const splitter=ctx.createChannelSplitter(2),analysers=[createAnalyser(),createAnalyser()];
    for(const a of analysers){
      a.fftSize=2048;a.minDecibels=-100;a.maxDecibels=-20;a.smoothingTimeConstant=.55;
    }
    inputs.forEach(input=>input.connect(splitter));
    splitter.connect(analysers[0],0);splitter.connect(analysers[1],1);
    analysers.forEach(a=>a.connect(analysisMute));
    return {analysers,dispose(){
      for(const input of inputs)try{input.disconnect(splitter);}catch{}
      splitter.disconnect();analysers.forEach(a=>a.disconnect());
    }};
  }
  const outputTap=tap([protection.output]);let disposed=false;
  return Object.freeze({input:volume,output:protection.output,tap,
    getOutputAnalysers:()=>outputTap.analysers,
    setVolume(value){
      if(!Number.isFinite(value)||value<0||value>1)throw RangeError("出力音量は0–100%です");
      if(disposed)throw Error("output stage disposed");
      volume.gain.setTargetAtTime(value,ctx.currentTime,.005);
    },
    dispose(){if(disposed)return;disposed=true;outputTap.dispose();volume.disconnect();protection.dispose();analysisMute.disconnect();}});
}
