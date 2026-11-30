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
