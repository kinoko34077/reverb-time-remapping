import {renderConvolution,comparisonInterval,alignPCM,mixAligned,secondsToFrames,validatePCM,DEFAULT_PCM_BUDGET_BYTES,checkPCMBudget,estimateConvolutionPCMBytes} from "./convolution.mjs";
import {planIRWindow} from "./ir-window.mjs";
import {PREVIEW_LEVEL} from "./output-protection.mjs";
import {renderIRSpectral} from "./ir-spectral.mjs";
import {validateCalibration,pcmRMS,rmsCorrection} from "./level-calibration.mjs";
import {createComparisonTimeline,createModeOutputContract} from "./comparison-timeline.mjs";
import {createFiniteAlignedReader,createProgressiveSignedComparisonReader} from "./progressive-signed-reader.mjs";
export const MODES=["dry","normal","reverse","ir-window","wet-buffer","wet-spectral","ir-spectral"];
const AVAILABLE_MODES=Object.freeze([...MODES]);
export async function prepareComparison(input,ir,{predelay=0,maxBytes=DEFAULT_PCM_BUDGET_BYTES,renderMono,irWindow,requiredMode=null,boundedAlignment=false,prepareSelectedWet=null}={}){
  const selectedModes=["normal","reverse","ir-window","ir-spectral"];
  if(requiredMode!==null&&!selectedModes.includes(requiredMode))throw RangeError("invalid required comparison mode");
  if(boundedAlignment&&requiredMode===null)throw RangeError("bounded alignment requires a selected mode");
  if(prepareSelectedWet!==null&&(!boundedAlignment||!["normal","ir-window","ir-spectral"].includes(requiredMode)||typeof prepareSelectedWet!=="function"))
    throw RangeError("lazy Wet requires bounded selected forward mode");
  const delay=secondsToFrames(predelay,input.sampleRate);
  const initialInterval=comparisonInterval(input,ir,delay),count=Math.max(input.channels.length,ir.channels.length);
  const irFrames=ir.channels[0].length,sourceEnd=(input.origin??0)+input.channels[0].length;
  function optionsFor(interval){
    const length=interval.end-interval.start;
    // Old/new aligned cache, worker IR copy, selected mix and transfer windows.
    // Native internal working memory remains outside this estimate.
    const reserve=4*count*length*10;
    if(!Number.isSafeInteger(interval.end)||!Number.isSafeInteger(reserve)||reserve>=maxBytes)
      throw RangeError("比較区間がPCM予算を超えています");
    return {delay,maxBytes:maxBytes-reserve,...(renderMono?{renderMono}:{})};
  }
  optionsFor(initialInterval);
  const align=(signal,interval)=>boundedAlignment?
    (signal.withInterval?signal.withInterval(interval):createFiniteAlignedReader(signal,{...interval,channelCount:count})):
    alignPCM(signal,{...interval,channelCount:count,maxBytes});
  const initialDry=align(input,initialInterval);
  const aligned=async(kernel,interval,opts)=>{
    if(prepareSelectedWet){
      checkPCMBudget(estimateConvolutionPCMBytes({inputFrames:input.channels[0].length,inputChannels:input.channels.length,
        kernelFrames:kernel.channels[0].length,kernelChannels:kernel.channels.length}),opts.maxBytes);
      return prepareSelectedWet(kernel,{interval,delay,channelCount:count});
    }
    return align(await renderConvolution(input,kernel,opts),interval);
  };
  async function prepareWindow(settings,interval,opts,render=true){
    const plan=planIRWindow(ir,settings);
    const kernel=render?plan.materialize():null;
    return {signal:kernel?await aligned(kernel,interval,opts):undefined,
      ...(kernel&&boundedAlignment?{kernel}:{}),
      range:plan.range,calibration:plan.calibration,scale:plan.scale};
  }
  const initialSpectral=normal=>({signal:normal,calibration:"natural",scale:1,trajectory:{
    startFrame:0,speed:1,boundary:"zero",loopStartFrame:0,loopEndFrame:irFrames,
    outputFrames:irFrames,renderedFrames:irFrames,endFrame:irFrames,
    algorithm:"exact-raw",fftFrames:2048,hopFrames:256,phaseLock:true}});
  // B requests only the selected reference. The historical all-mode caller
  // keeps its existing eager contract. Switching B modes reuses aligned Dry,
  // and never retains an unselected full-length Wet merely for a future edit.
  async function prepareSelected(mode,settings,interval,dry){
    const opts=optionsFor(interval),base={dry};
    if(mode===null||mode==="normal"){
      base.normal=await aligned(ir,interval,opts);
    }
    if(mode===null||mode==="reverse")
      base.reverse=align(await renderConvolution(input,ir,{...opts,reverse:true}),interval);
    const window=await prepareWindow(settings,interval,opts,mode===null||mode==="ir-window");
    return session(window,initialSpectral(mode===null?base.normal:undefined),interval,base,mode);
  }
  function session(window,spectral,interval,base,mode){
    const signals={...base,...(window.signal?{"ir-window":window.signal}:{}),
      ...(spectral.signal?{"ir-spectral":spectral.signal}:{})};
    const gain=PREVIEW_LEVEL,length=interval.end-interval.start;
    const sourceStart=(input.origin??0)-interval.start;
    const sourceTimelineEnd=Math.min(length,sourceStart+input.channels[0].length);
    function normalWetCalibrationAt(frame=0){
      const frames=Math.min(input.sampleRate,input.channels[0].length,sourceTimelineEnd-sourceStart);
      const center=Math.max(sourceStart,Math.min(sourceTimelineEnd-1,Math.round(frame)));
      const start=Math.max(sourceStart,Math.min(sourceTimelineEnd-frames,center-Math.floor(frames/2)));
      const result=(referenceRMS,wetRMS)=>Object.freeze({scale:rmsCorrection(referenceRMS,wetRMS),referenceRMS,wetRMS,
        windowStartFrame:start-sourceStart,windowFrames:frames});
      if(boundedAlignment)return Promise.all([base.dry.read(start,frames),base.normal.read(start,frames)])
        .then(([dry,wet])=>result(pcmRMS(dry.channels),pcmRMS(wet.channels)));
      return result(pcmRMS(base.dry.channels,start,start+frames),pcmRMS(base.normal.channels,start,start+frames));
    }
    function outputFor(mode,{sourceRevision=0,irRevision=0,mixRevision=0}={}){
      if(!["dry","normal","reverse","ir-window"].includes(mode))
        throw new RangeError("方式別出力契約が未定義です");
      const selectedKernel=mode==="ir-window"?window.range.endFrame-window.range.startFrame:irFrames;
      return createModeOutputContract({mode,timeline:createComparisonTimeline({interval,sampleRate:input.sampleRate}),
        sourceFrames:input.channels[0].length,sourceOrigin:input.origin??0,
        sourceSampleRate:input.sampleRate,irFrames:selectedKernel,
        delayFrames:delay,sourceRevision,irRevision,mixRevision});
    }
    return Object.freeze({signals,requiredMode:mode,lazyWet:!!prepareSelectedWet,availableModes:AVAILABLE_MODES,interval,sampleRate:input.sampleRate,length,
      timeline:createComparisonTimeline({interval,sampleRate:input.sampleRate}),outputFor,gain,irWindow:window.range,
      irFrames,irCalibration:window.calibration,irScale:window.scale,irWindowKernel:window.kernel,
      irSpectral:spectral.trajectory,irSpectralCalibration:spectral.calibration,irSpectralScale:spectral.scale,
      async withMode(next,settings){
        if(prepareSelectedWet||mode===null||!selectedModes.includes(next))throw RangeError("invalid selected comparison mode transition");
        return prepareSelected(next,settings,interval,base.dry);
      },
      async withIRWindow(settings){
        return session(await prepareWindow(settings,interval,optionsFor(interval),mode===null||mode==="ir-window"),spectral,interval,base,mode);
      },
      async withIRSpectral(settings={},renderKernel=renderIRSpectral){
        if(prepareSelectedWet&&mode!=="ir-spectral")throw RangeError("lazy Wet session is not an IR Spectral owner");
        const outputFrames=settings.outputFrames??irFrames;
        if(!Number.isSafeInteger(outputFrames)||outputFrames<1)
          throw RangeError("再合成長は正の有限サンプル数にしてください");
        // Longer kernels extend only the right edge. Never shift the shared
        // origin or discard an already accepted comparison range on shortening.
        const end=Math.max(interval.end,sourceEnd+delay+outputFrames-1);
        const target=end===interval.end?interval:{start:interval.start,end};
        const opts=optionsFor(target);
        const calibration=validateCalibration(settings.calibration??"natural");
        const kernel=await renderKernel(ir,{...settings,outputFrames,maxBytes:opts.maxBytes});
        const h=validatePCM(kernel);
        if(h.origin!==0||h.sampleRate!==ir.sampleRate||h.length!==outputFrames||h.channels.length!==ir.channels.length||
           !kernel.trajectory||kernel.trajectory.outputFrames!==outputFrames)throw Error("再合成IRの座標が不正です");
        const scale=calibration==="compensated"?rmsCorrection(pcmRMS(ir.channels),pcmRMS(h.channels)):1;
        const calibrated={...kernel,channels:scale===1?h.channels:h.channels.map(c=>Float32Array.from(c,v=>v*scale))};
        const signal=await aligned(calibrated,target,opts);
        // Pad accepted cached signals only; do not rerun normal/reverse/IR Window.
        const expanded=target===interval?base:Object.fromEntries(Object.entries(base).map(([name,pcm])=>[name,align(pcm,target)]));
        const nextWindow=target===interval||!window.signal?window:{...window,signal:align(window.signal,target)};
        return session(nextWindow,{signal,calibration,scale,trajectory:kernel.trajectory},target,expanded,mode);
      },
      select(mode,wet=.5,solo="mix",{normalCalibration="natural",normalCalibrationFrame=0}={}){
        if(!MODES.includes(mode)||!["mix","dry","wet"].includes(solo))throw RangeError("未知の比較方式");
        validateCalibration(normalCalibration);
        if(mode==="wet-buffer"||mode==="wet-spectral")throw Error("独立Wet再生経路が必要です");
        if(mode==="dry"||solo==="dry")return base.dry;
        if(!signals[mode])throw Error("比較方式のWetが未準備です");
        const normalWetCalibration=mode==="normal"&&normalCalibration==="compensated"?
          normalWetCalibrationAt(normalCalibrationFrame):null;
        const selection=normalWetCalibration=>{
          const wetScale=normalWetCalibration?.scale??1;
          if(solo==="wet")return wetScale===1?signals[mode]:{...signals[mode],wetCalibrationScale:wetScale,
            playbackGainScale:wetScale,normalWetCalibration};
          let selected;
          if(boundedAlignment){
            const reader=createProgressiveSignedComparisonReader(base.dry,signals[mode],{
              originFrame:0,mix:wet,solo,wetScale,roundScaledWet:true});
            selected={...reader,source:reader,origin:interval.start};
          }else selected=mixAligned(base.dry,signals[mode],wet,{maxBytes,wetScale});
          return mode==="normal"?{...selected,wetCalibrationScale:wetScale,normalWetCalibration}:selected;
        };
        return boundedAlignment&&normalWetCalibration?normalWetCalibration.then(selection):selection(normalWetCalibration);
      }});
  }
  return prepareSelected(requiredMode,irWindow,initialInterval,initialDry);
}
