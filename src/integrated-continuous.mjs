import {validatePCM,checkPCMBudget,DEFAULT_PCM_BUDGET_BYTES} from "./convolution.mjs";
import {renderIntegratedRaw} from "./integrated-raw.mjs";
import {createSpectralTimePitch} from "../shared/atf/source-spectral.mjs";
import {loopSourcePosition} from "../shared/atf/source-timeline.mjs";
import {createReflectedPCMSource} from "../shared/atf/reflected-pcm-source.mjs";

// Bounded OFFLINE T3 reference, not the real-time implementation. One
// independent phase history per nonzero excitation. Only the output sum,
// one synth and one small block are retained; no contribution matrix.
// The finite known clock permits STFT lookahead. Outside its right edge
// hold the last known age, and before placement use zero-extended pre-roll.
export const DEFAULT_INTEGRATED_HOP_BUDGET=4096;
export function renderIntegratedContinuous(input,ir,clock,{
  clockOrigin=0,delay=0,range={},fftFrames=1024,hopFrames=256,
  phaseLock=true,maxBytes=DEFAULT_PCM_BUDGET_BYTES,
  maxHops=DEFAULT_INTEGRATED_HOP_BUDGET
}={}){
  const x=validatePCM(input),h=validatePCM(ir);
  if(x.sampleRate!==h.sampleRate||h.origin!==0)throw RangeError("invalid integrated PCM coordinates");
  if(!(clock instanceof Float64Array)&&!Array.isArray(clock)||!clock.length)
    throw RangeError("finite clock history required");
  if(!Number.isSafeInteger(clockOrigin)||!Number.isSafeInteger(delay)||
     !Number.isSafeInteger(clockOrigin+clock.length)||!Number.isSafeInteger(x.origin+delay)||
     !Number.isSafeInteger(x.origin+delay+x.length))
    throw RangeError("invalid integrated clock coordinates");
  const placement=x.origin+delay,offset=placement-clockOrigin;
  if(!Number.isSafeInteger(offset)||offset<0)throw RangeError("missing placement clock history");
  if(![1024,2048,4096,8192].includes(fftFrames)||!Number.isSafeInteger(hopFrames)||
     hopFrames<1||fftFrames%hopFrames!==0||hopFrames>fftFrames/4||typeof phaseLock!=="boolean"||
     !Number.isSafeInteger(maxHops)||maxHops<1)
    throw RangeError("invalid integrated spectral work budget or configuration");
  const {lo=0,hi=h.length,boundary="zero"}=range;
  if(!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||lo<0||lo>=hi||hi>h.length||
     !["zero","repeat","pingpong"].includes(boundary))
    throw RangeError("invalid integrated IR range");
  let ordinary=lo===0&&hi===h.length&&boundary==="zero";
  for(let i=0;i<clock.length;i++){
    if(!Number.isFinite(clock[i]))throw RangeError("finite clock history required");
    if(clock[i]-clock[0]!==i)ordinary=false;
  }
  const nCh=Math.max(x.channels.length,h.channels.length);
  // Both the actual finite result and the Float64 sum are retained. Native
  // allocator/object overhead is not a hard heap guarantee.
  const fixedBytes=4*(x.length*x.channels.length+h.length*h.channels.length)+8*clock.length+
    12*clock.length*nCh+8*fftFrames*(h.channels.length*12+16)+512*h.channels.length;
  checkPCMBudget(fixedBytes,maxBytes);
  // Exact ordinary-clock condition remains the existing independent raw
  // reference; the spectral approximation must not replace this identity.
  if(ordinary){
    const raw=renderIntegratedRaw(input,ir,clock,{clockOrigin,delay,range,maxBytes});
    return {...raw,algorithm:"exact-raw",stats:{...raw.stats,hops:0,estimatedBytes:Math.max(fixedBytes,raw.stats.estimatedBytes)}};
  }
  const nonzero=j=>x.channels.some(c=>c[j]!==0);
  const admitted=Math.max(0,Math.min(x.length,clock.length-offset));
  let events=0,hops=0;
  for(let j=0;j<admitted;j++)if(nonzero(j)){
    const length=clock.length-offset-j;
    events++;
    // Number of STFT starts includes the shared synthesizer's initial OLA
    // pre-roll. Check BEFORE allocating or synthesizing any candidate.
    hops+=Math.ceil(length/hopFrames)+fftFrames/hopFrames-1;
    if(!Number.isSafeInteger(hops)||hops>maxHops)throw RangeError("Integrated continuous hop budget exceeded");
  }
  const reflected=boundary==="pingpong"?createReflectedPCMSource({channels:h.channels,startFrame:lo,endFrame:hi}):null;
  const loop={loopEnabled:boundary==="repeat",loopStartFrame:lo,loopEndFrame:hi};
  const sum=Array.from({length:nCh},()=>new Float64Array(clock.length));
  const block=Array.from({length:h.channels.length},()=>new Float32Array(128));
  const read=(ch,i)=>h.channels[ch][i];
  for(let j=0;j<admitted;j++){
    if(!nonzero(j))continue;
    const p=offset+j,anchor=clock[p],length=clock.length-p;
    const mapAge=age=>reflected?reflected.toSourceFrame(age-lo):loopSourcePosition(age,loop);
    const ageAt=position=>{
      // The virtual source is the output-local frame index, NOT IR age.
      // The existing synth supplies the exact center of each output hop.
      const i=Math.floor(position),f=position-i;
      const at=k=>k<0?anchor+k:clock[Math.min(clock.length-1,p+k)];
      return at(i)+(at(i+1)-at(i))*f-anchor;
    };
    const synth=createSpectralTimePitch({sourceSampleRate:h.sampleRate,outputSampleRate:h.sampleRate,
      channelCount:h.channels.length,fftFrames,hopFrames,phaseLock,
      mapAnalysisCenter:position=>mapAge(ageAt(position))});
    for(let k=0;k<length;){
      const count=Math.min(128,length-k),views=block.map(c=>c.subarray(0,count));
      const result=synth.render(views,{sourceFrame:k,speed:1,loopEnabled:false},read,h.length);
      if(result.missingFrames!==0)throw Error("Integrated IR PCM context missing");
      for(let i=0;i<count;i++){
        const age=clock[p+k+i]-anchor;
        if(!Number.isFinite(age))throw RangeError("invalid integrated age");
        if(boundary==="zero"&&(age<lo||age>=hi))continue;
        for(let c=0;c<nCh;c++)sum[c][p+k+i]+=x.channels[x.channels.length===1?0:c][j]*views[h.channels.length===1?0:c][i];
      }
      k+=count;
    }
  }
  const channels=sum.map(c=>Float32Array.from(c,v=>{
    const f=Math.fround(v);if(!Number.isFinite(f))throw RangeError("nonfinite integrated output");return f;
  }));
  return {origin:clockOrigin,sampleRate:x.sampleRate,channels,algorithm:"per-excitation-atf-spectral",
    history:{clockOrigin,clockEnd:clockOrigin+clock.length,firstPlacement:placement,admittedFrames:admitted,excitations:events},
    stats:{hops,maxHops,peakSynths:events?1:0,estimatedBytes:fixedBytes}};
}
