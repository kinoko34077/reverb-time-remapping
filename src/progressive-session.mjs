import {validatePCM} from "./convolution.mjs";
import {PREVIEW_LEVEL} from "./output-protection.mjs";
import {planIRWindow} from "./ir-window.mjs";
import {createComparisonTimeline,createModeOutputContract} from "./comparison-timeline.mjs";
import {createProgressiveReversePCMReader} from "./progressive-reverse-reader.mjs";
import {createProgressivePaddedReader,createProgressiveShiftedSourceReader,
  createProgressiveSignedComparisonReader} from "./progressive-signed-reader.mjs";
import {createProgressiveWetPCMReader} from "./progressive-wet-reader.mjs";
import {validateCalibration,pcmRMS,rmsCorrection,measureProgressiveRMSCorrection} from "./level-calibration.mjs";

const PROGRESSIVE_MODES=new Set(["dry","normal","reverse","ir-window","wet-buffer","wet-spectral","ir-spectral"]);
const AVAILABLE_MODES=Object.freeze([...PROGRESSIVE_MODES]);

export function createProgressiveSession(source,ir,{predelay=0,
  irWindowSettings={start:0,duration:.1,calibration:"natural"},processingRate=ir?.sampleRate,
  reverseReaderOptions={},renderedIR=null,irSpectralCalibration="natural",irSpectralScale=1}={}){
  if(!source||typeof source.read!=="function"||
     !Number.isSafeInteger(source.sourceFrames)||source.sourceFrames<1||
     ![1,2].includes(source.channelCount)||!Number.isFinite(source.sampleRate)||source.sampleRate<=0)
    throw new TypeError("逐次読込音源が不正です");
  const kernel=validatePCM(ir);
  const spectralKernel=renderedIR?{...validatePCM(renderedIR),trajectory:renderedIR.trajectory}:null;
  if(kernel.origin!==0||!Number.isFinite(predelay)||!Number.isFinite(processingRate)||processingRate<=0)
    throw new RangeError("IRまたはPredelayが不正です");
  if(spectralKernel&&(spectralKernel.origin!==0||spectralKernel.sampleRate!==kernel.sampleRate||
    spectralKernel.channels.length!==kernel.channels.length||!spectralKernel.trajectory||
    spectralKernel.trajectory.outputFrames!==spectralKernel.length))
    throw new RangeError("再合成IRの座標またはchが不正です");
  const window=planIRWindow(kernel,irWindowSettings);
  let selectedWindow=null;
  const windowKernel=()=>selectedWindow??=window.materialize();
  const signedDelayFrames=Math.round(predelay*source.sampleRate);
  const delayFrames=Math.max(0,signedDelayFrames);
  const irFramesAtSourceRate=Math.max(1,Math.round(kernel.channels[0].length*source.sampleRate/kernel.sampleRate));
  const wetOutputFrames=source.sourceFrames+delayFrames+irFramesAtSourceRate-1;
  // No IR/preset-dependent attenuation; the common final output protection
  // owns the playback peak boundary, not this material/session.
  const gain=PREVIEW_LEVEL;
  const length=source.sourceFrames,sampleRate=source.sampleRate;
  const interval={start:0,end:length};
  const reverseDelayFrames=Math.round(predelay*sampleRate);
  const reverseIRFrames=Math.max(1,Math.round(kernel.channels[0].length*sampleRate/kernel.sampleRate));
  const reverseInterval={start:Math.min(0,reverseDelayFrames-(reverseIRFrames-1)),
    end:Math.max(length,length+reverseDelayFrames)};
  const reverseTimeline=createComparisonTimeline({interval:reverseInterval,sampleRate});
  const outputReaders=new Map();
  const normalWetCalibrationCache=new Map();
  async function measureNormalWetCalibration(frame=0){
    const frames=Math.min(sampleRate,source.sourceFrames);
    const sourceFrame=Math.round(frame)+outputFor("normal").timeline.start;
    const windowStart=Math.max(0,Math.min(source.sourceFrames-frames,
      sourceFrame-Math.floor(frames/2)));
    let normalWetCalibrationPromise=normalWetCalibrationCache.get(windowStart);
    if(!normalWetCalibrationPromise){
      normalWetCalibrationPromise=(async()=>{
        const wet=await createProgressiveWetPCMReader(source,kernel,{predelaySeconds:Math.max(0,predelay),
          processingRate,windowFrames:65_536,maxCachedWindows:2});
        try{return await measureProgressiveRMSCorrection(source,wet,{windowFrames:sampleRate,
          windowCount:1,centerFrame:windowStart+frames/2,
          wetFrameOffset:Math.max(0,-Math.round(predelay*sampleRate)),priority:"playback"});}
        finally{wet.dispose();}
      })().catch(error=>{normalWetCalibrationCache.delete(windowStart);throw error;});
      normalWetCalibrationCache.set(windowStart,normalWetCalibrationPromise);
      if(normalWetCalibrationCache.size>4)normalWetCalibrationCache.delete(normalWetCalibrationCache.keys().next().value);
    }
    return normalWetCalibrationPromise;
  }
  function outputFor(mode,{sourceRevision=0,irRevision=0,mixRevision=0}={}){
    if(!PROGRESSIVE_MODES.has(mode))
      throw new RangeError("方式別出力契約が未定義です");
    if(mode==="ir-spectral"&&!spectralKernel)throw new Error("IR Spectral kernel is not prepared");
    const selectedKernel=mode==="ir-spectral"?spectralKernel:kernel;
    const selectedFrames=mode==="ir-window"?window.range.endFrame-window.range.startFrame:selectedKernel.channels[0].length;
    const selectedIRFrames=Math.max(1,Math.round(selectedFrames*sampleRate/selectedKernel.sampleRate));
    const selectedDelay=mode==="reverse"?reverseDelayFrames:signedDelayFrames;
    const outputInterval=mode==="reverse"?reverseInterval:mode==="dry"?interval:
      predelay<0?{start:selectedDelay,end:Math.max(length,length+selectedDelay+selectedIRFrames-1)}:
        {start:0,end:length+selectedDelay+selectedIRFrames-1};
    const timeline=createComparisonTimeline({interval:outputInterval,sampleRate});
    return createModeOutputContract({mode,timeline,sourceFrames:length,sourceSampleRate:sampleRate,
      irFrames:selectedIRFrames,delayFrames:selectedDelay,sourceRevision,irRevision,mixRevision});
  }
  return Object.freeze({
    progressive:true,availableModes:AVAILABLE_MODES,source,ir:kernel,length,sampleRate,processingRate,predelay,
    interval,timeline:createComparisonTimeline({interval,sampleRate}),wetOutputFrames,irFrames:kernel.channels[0].length,irSampleRate:kernel.sampleRate,
    irWindow:window.range,irCalibration:window.calibration,irScale:window.scale,get irWindowKernel(){return windowKernel();},
    irSpectral:spectralKernel?.trajectory??null,irSpectralCalibration,irSpectralScale,
    gain,outputFor,
    async withIRWindow(settings){return createProgressiveSession(source,kernel,{predelay,irWindowSettings:settings,processingRate,reverseReaderOptions,
      renderedIR:spectralKernel,irSpectralCalibration,irSpectralScale});},
    async withIRSpectral(settings={},renderKernel){
      if(typeof renderKernel!=="function")throw new TypeError("IR Spectral renderer is required");
      const outputFrames=settings.outputFrames??kernel.channels[0].length;
      if(!Number.isSafeInteger(outputFrames)||outputFrames<1)throw RangeError("再合成長は正の有限サンプル数にしてください");
      const renderedResult=await renderKernel(kernel,{...settings,outputFrames});
      const trajectory=renderedResult?.trajectory;
      const rendered={...validatePCM(renderedResult),trajectory};
      if(rendered.origin!==0||rendered.sampleRate!==kernel.sampleRate||rendered.length!==outputFrames||
         rendered.channels.length!==kernel.channels.length||!rendered.trajectory||rendered.trajectory.outputFrames!==outputFrames)
        throw Error("再合成IRの座標が不正です");
      const calibration=validateCalibration(settings.calibration??"natural");
      const scale=calibration==="compensated"?
        rmsCorrection(pcmRMS(kernel.channels),pcmRMS(rendered.channels)):1;
      const calibrated=scale===1?rendered:{...rendered,channels:rendered.channels.map(c=>Float32Array.from(c,v=>v*scale))};
      return createProgressiveSession(source,kernel,{predelay,irWindowSettings,processingRate,reverseReaderOptions,
        renderedIR:calibrated,irSpectralCalibration:calibration,irSpectralScale:scale});
    },
    withProcessingRate(rate){return createProgressiveSession(source,kernel,{predelay,irWindowSettings,processingRate:rate,reverseReaderOptions,
      renderedIR:spectralKernel,irSpectralCalibration,irSpectralScale});},
    // Borrow the accepted playback reader's unscaled Wet cache. Never change
    // its mix/solo or construct another convolution reader for inspection.
    async readWetReference(mode,start,count,options){
      const reader=outputReaders.get(mode==="reverse"?mode:`signed-mix:${mode}`);
      if(!reader?.readWet)throw Error("Wet reference unavailable");
      return reader.readWet(start,count,options);
    },
    async select(mode,mix=.25,solo="mix",{normalCalibration="natural",normalCalibrationFrame=0}={}){
    if(!PROGRESSIVE_MODES.has(mode)&&mode!=="reverse")throw Error("この長尺音源では選択方式の比較準備は未対応です");
      if(!Number.isFinite(mix)||mix<0||mix>1||!["mix","dry","wet"].includes(solo))
        throw new RangeError("無効な試聴比率");
      validateCalibration(normalCalibration);
      const normalWetCalibration=mode==="normal"&&normalCalibration==="compensated"&&solo!=="dry"?
        await measureNormalWetCalibration(normalCalibrationFrame):null;
      const wetCalibrationScale=normalWetCalibration?.scale??1;
      if(predelay<0&&mode!=="reverse"){
        const comparisonMode=mode==="dry"?"normal":mode==="wet-buffer"||mode==="wet-spectral"?"wet-buffer":mode;
        const timeline=outputFor(comparisonMode).timeline,frameCount=timeline.length,origin=timeline.start;
        if(mode==="dry"){
          let reader=outputReaders.get("signed-dry");
          if(!reader){reader=createProgressiveShiftedSourceReader(source,{originFrame:origin,outputFrames:frameCount});
            outputReaders.set("signed-dry",reader);}
          return {source:reader,sourceFrames:frameCount,sampleRate,mode:"signed-dry",origin,predelay};
        }
        if(mode==="wet-buffer"||mode==="wet-spectral"){
          let reader=outputReaders.get("signed-wet");
          if(!reader){const wetReader=await createProgressiveWetPCMReader(source,kernel,{predelaySeconds:0,processingRate});
            reader=createProgressivePaddedReader(wetReader,{outputFrames:frameCount});
            outputReaders.set("signed-wet",reader);}
          return {source:reader,sourceFrames:reader.sourceFrames,sampleRate,mode:"signed-wet",origin,
            output:outputFor(mode),ir:kernel,mix,solo,predelay,processingRate};
        }
        const selectedKernel=mode==="ir-window"?windowKernel():mode==="ir-spectral"?spectralKernel:kernel;
        if(mode==="ir-spectral"&&!selectedKernel)throw Error("IR Spectral kernel is not prepared");
        const key=`signed-mix:${mode}`;
        const readerWetScale=mode==="normal"&&solo!=="wet"?wetCalibrationScale:1;
        let reader=outputReaders.get(key);
        if(!reader){
          const wetPCM=await createProgressiveWetPCMReader(source,selectedKernel,{predelaySeconds:0,processingRate});
          const wetReader=createProgressivePaddedReader(wetPCM,{outputFrames:frameCount});
          reader=createProgressiveSignedComparisonReader(source,wetReader,{originFrame:origin,mix,solo,
            wetScale:readerWetScale});
          outputReaders.set(key,reader);
        }else reader.setMix(mix,solo,readerWetScale);
        return {source:reader,sourceFrames:reader.sourceFrames,sampleRate,mode:"signed-mix",origin,
          output:outputFor(mode),ir:selectedKernel,mix,solo,predelay,processingRate,
          wetCalibrationScale:readerWetScale,
          playbackGainScale:mode==="normal"&&solo==="wet"?wetCalibrationScale:1,
          normalWetCalibration:mode==="normal"?normalWetCalibration:null};
      }
      if(mode==="reverse"){
        let reader=outputReaders.get(mode);
        if(!reader){reader=await createProgressiveReversePCMReader(source,kernel,outputFor(mode),
          {...reverseReaderOptions,processingRate});outputReaders.set(mode,reader);}
        reader.setMix(mix,solo);
        return {source:reader,sourceFrames:reverseTimeline.length,wetOutputFrames:reverseTimeline.length,
          sampleRate,mode,output:outputFor(mode),ir:kernel,mix,solo,predelay};
      }
      if(mode==="ir-spectral"){
        if(!spectralKernel)throw Error("IR Spectral kernel is not prepared");
        // The remapped IR is a finite kernel; the existing Normal graph streams
        // the full Source through it without materializing the Source PCM.
        return {source,sourceFrames:length,wetOutputFrames:length+delayFrames+spectralKernel.length-1,
          sampleRate,mode:"normal",output:outputFor(mode),ir:spectralKernel,mix,solo,predelay};
      }
      if(mode==="wet-buffer"||mode==="wet-spectral"){
        // Wet scrubbing owns a second, independent time axis. The shared
        // progressive reader supplies bounded convolution windows; the scrub
        // pair selects raw or PV playback from the requested mode.
        return {source,sourceFrames:length,wetOutputFrames,sampleRate,mode:"normal",
          output:outputFor(mode),ir:kernel,mix,solo,predelay,processingRate};
      }
      return {source,sourceFrames:length,wetOutputFrames, sampleRate,mode,
        output:outputFor(mode),
        ir:mode==="ir-window"?windowKernel():kernel,mix,solo,predelay,
        wetCalibrationScale:mode==="normal"?wetCalibrationScale:1,
        normalWetCalibration:mode==="normal"?normalWetCalibration:null};
    },
    dispose(){for(const reader of outputReaders.values())reader.dispose();outputReaders.clear();}
  });
}
