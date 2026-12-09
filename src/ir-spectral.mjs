import {createSpectralTimePitch} from "../shared/atf/source-spectral.mjs";
import {createSourceTimeline,validatePlaybackSpeed} from "../shared/atf/source-timeline.mjs";
import {createReflectedPCMSource} from "../shared/atf/reflected-pcm-source.mjs";
import {validatePCM,checkPCMBudget,DEFAULT_PCM_BUDGET_BYTES,renderConvolution} from "./convolution.mjs";

// Number of output sample centers in a finite half-open age interval.
// The negative direction includes its lower endpoint, unlike the upper
// endpoint of a forward scan. Zero speed has no finite exhaustion point.
export function finiteIRScanFrames({startFrame,speed,loopStartFrame,loopEndFrame}){
  validatePlaybackSpeed(speed);
  if(!Number.isSafeInteger(loopStartFrame)||!Number.isSafeInteger(loopEndFrame)||
    !Number.isSafeInteger(startFrame)||loopStartFrame<0||startFrame<loopStartFrame||startFrame>=loopEndFrame)
    throw RangeError("IR start outside selected interval");
  if(speed===0)return Infinity;
  return speed>0?Math.ceil((loopEndFrame-startFrame)/speed):
    Math.floor((startFrame-loopStartFrame)/-speed)+1;
}

// R4a: finite kernel generation, not a Wet-cache effect and not the
// per-excitation age clock. Reuse complex STFT/phase and original context.
export function renderIRSpectral(ir,settings={}){
  const h=validatePCM(ir);
  if(h.origin!==0)throw RangeError("IR must use zero-based age");
  const {startFrame=0,speed=1,outputFrames=h.length,boundary="zero",
    loopStartFrame=0,loopEndFrame=h.length,fftFrames=2048,hopFrames=256,
    phaseLock=true,maxBytes=DEFAULT_PCM_BUDGET_BYTES}=settings;
  validatePlaybackSpeed(speed);
  if(!Number.isSafeInteger(outputFrames)||outputFrames<1||
     !Number.isSafeInteger(startFrame)||startFrame<0||startFrame>=h.length||
     !["zero","repeat","pingpong"].includes(boundary))throw RangeError("invalid finite IR trajectory");
  if(!Number.isSafeInteger(loopStartFrame)||!Number.isSafeInteger(loopEndFrame)||
     loopStartFrame<0||loopStartFrame>=loopEndFrame||loopEndFrame>h.length)
    throw RangeError("invalid IR repeat interval");
  if(startFrame<loopStartFrame||startFrame>=loopEndFrame)
    throw RangeError(boundary==="zero"?"IR start outside selected interval":"IR start outside repeat interval");
  if(![1024,2048,4096,8192].includes(fftFrames)||!Number.isInteger(hopFrames)||
    hopFrames<1||fftFrames%hopFrames!==0||hopFrames>fftFrames/4||typeof phaseLock!=="boolean")
    throw RangeError("invalid spectral IR settings");
  const channelsCount=h.channels.length;
  // Estimate input/output and spectral working arrays, not an engine-wide
  // memory guarantee. An infinite fixed kernel is never allocated.
  checkPCMBudget(4*channelsCount*(h.length+outputFrames)+
    8*fftFrames*(channelsCount*12+16),maxBytes);
  const channels=h.channels.map(()=>new Float32Array(outputFrames));
  // Reflect only the analysis center; never analyze the virtual reflected PCM.
  // Both coordinate mapping and phase synthesis are owned by shared ATF.
  const reflected=boundary==="pingpong"?createReflectedPCMSource({
    channels:h.channels,startFrame:loopStartFrame,endFrame:loopEndFrame}):null;
  const clock=createSourceTimeline({sourceFrames:reflected?.sourceFrames??h.length,
    sourceSampleRate:h.sampleRate,outputSampleRate:h.sampleRate,
    startFrame:reflected?reflected.toVirtualFrame(startFrame):startFrame,speed,
    loopStartFrame:reflected?0:loopStartFrame,loopEndFrame:reflected?.sourceFrames??loopEndFrame,
    loopEnabled:boundary!=="zero"});
  const scanFrames=boundary==="zero"?Math.min(outputFrames,finiteIRScanFrames({startFrame,speed,loopStartFrame,loopEndFrame})):outputFrames;
  let renderedFrames=0;
  let algorithm="exact-raw";
  // Identity at ordinary forward scan is a numerical requirement, not a
  // claim that phase-vocoder reconstruction is exact at all speeds.
  if(speed===1&&boundary==="zero"){
    renderedFrames=scanFrames;
    for(let ch=0;ch<channelsCount;ch++)
      channels[ch].set(h.channels[ch].subarray(startFrame,startFrame+renderedFrames));
    clock.advance(renderedFrames);
  }else{
    const synth=createSpectralTimePitch({sourceSampleRate:h.sampleRate,outputSampleRate:h.sampleRate,
      channelCount:channelsCount,fftFrames,hopFrames,phaseLock,
      mapAnalysisCenter:reflected?.toSourceFrame??null});
    algorithm=synth.state.algorithm;
    const read=(ch,index)=>h.channels[ch][index];
    // The shared synth reads the original complex local context. The age
    // clock is finite and separate from the carrier output time.
    // Only the output reference trajectory is bounded by the selection.
    // Preserve the original IR context for the phase-vocoder window.
    while(renderedFrames<scanFrames){
      const count=Math.min(128,scanFrames-renderedFrames);
      const views=channels.map(c=>c.subarray(renderedFrames,renderedFrames+count));
      const result=synth.render(views,clock.state,read,h.length);
      if(result.missingFrames!==0)throw Error("IR PCM context missing");
      clock.advance(count);renderedFrames+=count;
    }
  }
  if(!channels.every(c=>c.every(Number.isFinite)))throw Error("nonfinite spectral IR");
  return {origin:0,sampleRate:h.sampleRate,channels,trajectory:{
    startFrame,speed,boundary,loopStartFrame,loopEndFrame,outputFrames,renderedFrames,
    endFrame:reflected?reflected.toSourceFrame(clock.state.sourceFrame):boundary==="zero"?
      Math.max(loopStartFrame,Math.min(loopEndFrame,clock.state.sourceFrame)):clock.state.sourceFrame,
    algorithm,fftFrames,hopFrames,phaseLock}};
}

export async function renderSpectralWet(input,ir,settings={},convolutionOptions={}){
  const kernel=renderIRSpectral(ir,settings);
  const wet=await renderConvolution(input,kernel,convolutionOptions);
  return {kernel,wet};
}
