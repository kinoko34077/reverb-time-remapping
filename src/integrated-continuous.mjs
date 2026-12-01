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
function contributionMapping(h,{lo,hi,boundary}){
  const mapping=contributionMapping(h,{lo,hi,boundary});
  return {
    map:age=>reflected?reflected.toSourceFrame(age-lo):loopSourcePosition(age,loop),
    audible:age=>boundary!=="zero"||age>=lo&&age<hi
  };
}
function contributionSynth(h,{fftFrames,hopFrames,phaseLock},mapping,ageAt){
  return createSpectralTimePitch({sourceSampleRate:h.sampleRate,outputSampleRate:h.sampleRate,
    channelCount:h.channels.length,fftFrames,hopFrames,phaseLock,
    mapAnalysisCenter:position=>mapping.map(ageAt(position))});
}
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
    const ageAt=position=>{
      // The virtual source is the output-local frame index, NOT IR age.
      // The existing synth supplies the exact center of each output hop.
      const i=Math.floor(position),f=position-i;
      const at=k=>k<0?anchor+k:clock[Math.min(clock.length-1,p+k)];
      return at(i)+(at(i+1)-at(i))*f-anchor;
    };
    const synth=contributionSynth(h,{fftFrames,hopFrames,phaseLock},mapping,ageAt);
    for(let k=0;k<length;){
      const count=Math.min(128,length-k),views=block.map(c=>c.subarray(0,count));
      const result=synth.render(views,{sourceFrame:k,speed:1,loopEnabled:false},read,h.length);
      if(result.missingFrames!==0)throw Error("Integrated IR PCM context missing");
      for(let i=0;i<count;i++){
        const age=clock[p+k+i]-anchor;
        if(!Number.isFinite(age))throw RangeError("invalid integrated age");
        if(!mapping.audible(age))continue;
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

// Incremental continuous T3 reference. This is a bounded, causal candidate,
// not a deadline-qualified dense-audio engine. The caller supplies actual
// input PCM and the accepted age clock in order, in processing-rate frames.
// Delay output by half the FFT window so STFT never reads a future command.
// Retain every admitted nonzero contribution until explicit reset/disposal;
// age-out is NOT deletion (a later reverse/seek can revive it).
export function createIntegratedContinuousStream(ir,{
  inputChannels=1,range={},fftFrames=1024,hopFrames=256,phaseLock=true,
  maxEvents,maxBlockFrames=128,maxBytes=DEFAULT_PCM_BUDGET_BYTES
}={}){
  const h=validatePCM(ir),{lo=0,hi=h.length,boundary="zero"}=range;
  if(h.origin!==0||![1,2].includes(inputChannels)||
     ![1024,2048,4096,8192].includes(fftFrames)||
     !Number.isSafeInteger(hopFrames)||hopFrames<1||fftFrames%hopFrames!==0||hopFrames>fftFrames/4||
     typeof phaseLock!=="boolean"||!Number.isSafeInteger(maxEvents)||maxEvents<1||
     !Number.isSafeInteger(maxBlockFrames)||maxBlockFrames<1||
     !Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||lo<0||lo>=hi||hi>h.length||
     !["zero","repeat","pingpong"].includes(boundary))
    throw RangeError("invalid incremental T3 configuration");
  const nCh=Math.max(inputChannels,h.channels.length),latencyFrames=fftFrames/2;
  const clockCapacity=latencyFrames+maxBlockFrames+2;
  // Conservative array budget, not JS allocator or render-deadline guarantee.
  const perEventBytes=8*fftFrames*(12*h.channels.length+16)+512*h.channels.length+128;
  const fixedBytes=4*h.length*h.channels.length+8*clockCapacity+
    (4*h.channels.length+12*nCh)*maxBlockFrames;
  const reservedBytes=fixedBytes+perEventBytes*maxEvents;
  if(!Number.isSafeInteger(reservedBytes))throw RangeError("incremental T3 budget overflow");
  checkPCMBudget(reservedBytes,maxBytes);
  const mapping=contributionMapping(h,{lo,hi,boundary}),clock=new Float64Array(clockCapacity);
  const read=(ch,i)=>h.channels[ch][i],events=[];
  const scratch=Array.from({length:h.channels.length},()=>new Float32Array(maxBlockFrames));
  let received=0,failed=null;
  function clockAt(n){
    if(!Number.isSafeInteger(n)||n<Math.max(0,received-clockCapacity)||n>=received)
      throw RangeError("incremental T3 clock history unavailable");
    return clock[n%clockCapacity];
  }
  function makeSynth(event){
    const at=k=>k<0?event.anchor+k:clockAt(event.placement+k);
    const ageAt=position=>{
      const i=Math.floor(position),f=position-i,a=at(i);
      return a+(f===0?0:(at(i+1)-a)*f)-event.anchor;
    };
    return contributionSynth(h,{fftFrames,hopFrames,phaseLock},mapping,ageAt);
  }
  const snapshot=()=>Object.freeze({receivedFrames:received,outputThrough:received-latencyFrames,
    latencyFrames,retainedEvents:events.length,maxEvents,estimatedReservedBytes:reservedBytes,failed});
  function process(input,ageClock,{excitation=true}={}){
    if(failed)throw Error("incremental T3 failed; explicit reset required: "+failed);
    const count=input?.[0]?.length;
    if(!Array.isArray(input)||input.length!==inputChannels||!Number.isSafeInteger(count)||count<1||count>maxBlockFrames||
       !input.every(c=>c instanceof Float32Array&&c.length===count&&c.every(Number.isFinite))||
       !(ageClock instanceof Float64Array)||ageClock.length!==count||!ageClock.every(Number.isFinite)||
       typeof excitation!=="boolean"||!Number.isSafeInteger(received+count))
      throw RangeError("invalid incremental T3 block");
    let admit=0;
    if(excitation)for(let i=0;i<count;i++)if(input.some(c=>c[i]!==0))admit++;
    // Atomic admission: refusal does not move clocks, change phase, erase
    // existing events or silently suppress any samples in the input block.
    if(events.length+admit>maxEvents)throw RangeError("incremental T3 event budget exceeded");
    const outputStart=received-latencyFrames;
    const sum=Array.from({length:nCh},()=>new Float64Array(count));
    try{
      for(let i=0;i<count;i++){
        const n=received+i,anchor=ageClock[i];clock[n%clockCapacity]=anchor;
        if(excitation&&input.some(c=>c[i]!==0))
          events.push({placement:n,anchor,amplitudes:input.map(c=>c[i]),synth:null});
      }
      received+=count;
      for(const event of events){
        const offset=Math.max(0,event.placement-outputStart);
        if(offset>=count)continue;
        const k=outputStart+offset-event.placement,length=count-offset;
        event.synth??=makeSynth(event);
        if(event.synth.state.outputFrames!==k)throw Error("incremental T3 synthesis clock discontinuity");
        const views=scratch.map(c=>c.subarray(0,length));
        const result=event.synth.render(views,{sourceFrame:k,speed:1,loopEnabled:false},read,h.length);
        if(result.missingFrames!==0)throw Error("incremental T3 IR context missing");
        for(let i=0;i<length;i++){
          const age=clockAt(outputStart+offset+i)-event.anchor;
          if(!Number.isFinite(age))throw RangeError("nonfinite incremental age");
          if(!mapping.audible(age))continue;
          for(let c=0;c<nCh;c++)sum[c][offset+i]+=event.amplitudes[inputChannels===1?0:c]*views[h.channels.length===1?0:c][i];
        }
      }
      const channels=sum.map(c=>Float32Array.from(c,v=>{
        const f=Math.fround(v);if(!Number.isFinite(f))throw RangeError("nonfinite incremental T3 output");return f;
      }));
      return {outputStart,channels,admitted:admit,state:snapshot()};
    }catch(error){
      // No false claim of rollback after stateful phase advancement.
      failed=String(error?.message??error);throw error;
    }
  }
  function reset(){events.length=0;received=0;clock.fill(0);failed=null;}
  return Object.freeze({process,reset,get state(){return snapshot();}});
}
