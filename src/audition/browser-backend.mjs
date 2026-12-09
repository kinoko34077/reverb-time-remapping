import {makeSource,makeIR,readLocalAudio,SAMPLE_RATE} from "../materials.mjs";
import {openProgressiveMaterial,estimatePreparedComparisonBytes,resamplePCM,leaseProgressiveMaterial} from "../progressive-material.mjs";
import {prepareComparison} from "../comparison-session.mjs";
import {createContributionReferenceSession,validateContributionSchedule} from "../integrated-reference-session.mjs";
import {extractIRWindow} from "../ir-window.mjs";
import {secondsToFrames} from "../convolution.mjs";
import {SOURCE_WINDOW_FRAMES} from "../../shared/atf/source-pcm-renderer.mjs";
import {createProgressiveSession} from "../progressive-session.mjs";
import {createProgressiveShiftedSourceReader,createProgressivePaddedReader,createFiniteAlignedReader} from "../progressive-signed-reader.mjs";
import {createProgressiveWetPCMReader} from "../progressive-wet-reader.mjs";
import {createIntegratedLiveBundle} from "../integrated-live-bundle.mjs";
import {matchKernelSampleRate} from "../progressive-convolution.mjs";
import {createPreviewOutputStage} from "../output-protection.mjs";
import {createPreviewPlayer} from "../preview-player.mjs";
import {finiteIRScanFrames} from "../ir-spectral.mjs";
import {createIRSpectralWorker} from "../ir-spectral-worker.mjs";
import {createPCMSpectrum} from "../../shared/atf/pcm-spectrum.mjs";
import {createAudioOutputRouter,bindAudioMediaSession} from "../../shared/atf/audio-route.mjs";

const framesOf=pcm=>pcm?.sourceFrames??pcm?.channels?.[0]?.length??0;
const meta=(pcm,domain,origin=0)=>({domain,origin,frames:framesOf(pcm),sampleRate:pcm.sampleRate,channels:pcm.channelCount??pcm.channels.length});
const abort=signal=>{if(signal.aborted)throw Error("preparation cancelled");};

// Browser/audio dependencies live here, not in the presentation. Use the
// accepted finite comparison and progressive reader/session contracts.
export function createBrowserAuditionBackend({createContext=()=>new AudioContext(),
  createMediaElement=typeof document==="undefined"?null:()=>{
    const element=document.createElement("audio");element.hidden=true;element.playsInline=true;
    document.body.append(element);return element;
  },mediaSession=globalThis.navigator?.mediaSession??null,
  isExternalPause=()=>!!globalThis.document?.hidden||mediaSession?.playbackState==="paused"}={}){
  let ctx=null,closed=false,output=null,router=null,mediaBinding=null,transport=null,lastMediaKey="",notificationQueued=false;
  const spectralWorker=createIRSpectralWorker();
  const notify=()=>{
    if(notificationQueued||closed)return;notificationQueued=true;
    queueMicrotask(()=>{notificationQueued=false;if(!closed)transport?.changed?.();});
  };
  function bindTransport(commands){transport=commands;}
  function ensureOutput(){
    if(router)return;
    output=createPreviewOutputStage(ctx,{destination:null});
    router=createAudioOutputRouter({context:ctx,input:output.output,createMediaElement,isExternalPause,
      onExternalPause:()=>transport?.pause?.(),onState:notify});
    mediaBinding=bindAudioMediaSession({session:mediaSession,commands:{
      play:()=>transport?.play?.(),pause:()=>transport?.pause?.(),stop:()=>transport?.stop?.(),
      seekto:seconds=>transport?.seekto?.(seconds)
    },createMetadata:typeof globalThis.MediaMetadata==="function"?title=>new MediaMetadata({title}):undefined});
  }
  function updateOutput({intent,running,pending,title}){
    if(closed||!router)return;
    const playing=intent==="playing"&&(running||(pending&&router.state.playing));
    const key=JSON.stringify([playing,title]);
    if(key!==lastMediaKey){lastMediaKey=key;mediaBinding?.update({playing,title});}
    if(playing&&!router.state.playing)void router.start().catch(notify);
    else if(!playing&&router.state.playing)router.pause();
  }
  const outputState=()=>router?.state??{playing:false,route:"stopped",reason:null,mediaAvailable:false};
  // Context creation supplies the processing rate and graph, not permission
  // to produce audio. A file selection never waits for resume().
  function initialize(){
    if(closed)throw Error("audio backend disposed");
    if(!ctx){
      ctx=createContext();
      try{if(globalThis.navigator?.audioSession)navigator.audioSession.type="playback";}catch{}
      ensureOutput();
    }
    return ctx;
  }
  async function activate(){
    const context=initialize();
    if(context.state!=="running")await context.resume();
    return context;
  }
  async function prepare(settings,{signal,previous=null}){
    const {source,ir,placement}=settings;
    let reader=null,session=null,sourcePCM=null,lazyWet=null;
    try{
      const sameIR=previous?.settings.ir===ir;
      const kernel=sameIR?previous.kernel:ir.file?await readLocalAudio(ir.file,{signal}):makeIR(ir.kind,ir.params);
      abort(signal);
      const predelay=placement.frames/placement.sampleRate;
      const cached=previous?.settings.source===source&&previous.sourcePCM?.sampleRate===kernel.sampleRate?previous.sourcePCM:null;
      if(cached)sourcePCM=cached;
      else if(source.file){
        const preferNative=metadata=>estimatePreparedComparisonBytes({
          sourceFrames:metadata.sourceFrames,sourceSampleRate:metadata.sampleRate,
          sourceChannels:metadata.channelCount,irFrames:framesOf(kernel),irSampleRate:kernel.sampleRate,
          irChannels:kernel.channels.length,processingRate:kernel.sampleRate,delaySeconds:predelay}).withinBudget;
        const previousReader=previous?.settings.source===source?previous.sourceReader:null;
        reader=previousReader?previousReader.retain():await openProgressiveMaterial(source.file,{preferNative});
        abort(signal);
        if(reader.nativePreferred||preferNative(reader)){
          reader.dispose();reader=null;
          sourcePCM=await resamplePCM(await readLocalAudio(source.file,{signal}),kernel.sampleRate);
        }else if(reader.canReadPCM===false)throw Error("原音: 長尺素材の逐次デコードが利用できません（"+reader.progressiveError+"）。全長の一括準備はPCM予算を超えます。");
        else if(!previousReader)reader=leaseProgressiveMaterial(reader);
      }else sourcePCM=await resamplePCM(makeSource(source.kind,source.params),kernel.sampleRate);
      abort(signal);
      if(settings.strategy==="integrated-live"){
        if(!sourcePCM||reader||predelay!==0)throw Error("T3 live requires finite sparse input and zero placement");
        if(sourcePCM.sampleRate!==ctx.sampleRate){
          if(source.kind!=="impulse"||source.file)throw Error("T3 sparse recorded input must match output sample rate");
          sourcePCM=makeSource("impulse",{...source.params,sampleRate:ctx.sampleRate});
        }
        const processingIR=await matchKernelSampleRate(ctx,kernel);abort(signal);
        return createIntegratedLiveBundle(ctx,{sourcePCM,kernel,processingIR,settings,output});
      }
      const range=settings.range;
      if(range&&range.sampleRate!==kernel.sampleRate)throw RangeError("IR range sample-rate mismatch");
      const irWindow=range?{start:range.start/kernel.sampleRate,duration:(range.end-range.start)/kernel.sampleRate,calibration:"natural"}:undefined;
      // Apply the same selected age interval to the existing T2 reverse kernel.
      // Preserve original IR coordinates for editing/analysis; only the DSP input is cropped.
      const croppedReverse=settings.strategy==="reverse"&&!!irWindow;
      const effectiveKernel=croppedReverse?extractIRWindow(kernel,irWindow):kernel;
      // Forward live convolution already renders the audible output.
      // Preparing the same full Wet again is unnecessary until a material
      // reference is actually read. Independent Wet playback stays on the
      // existing bounded/finite selection contract.
      const deferWet=!!sourcePCM&&["normal","ir-window","ir-spectral"].includes(settings.strategy)&&predelay>=0&&predelay<=60;
      const reuseFinite=!croppedReverse&&!(previous?.settings.strategy==="reverse"&&previous.settings.range)&&previous?.baseSession&&!previous.baseSession.lazyWet&&!deferWet&&!previous.progressive&&cached&&sameIR&&
        previous.settings.placement.frames===placement.frames&&previous.settings.placement.sampleRate===placement.sampleRate;
      // Reuse actual accepted finite comparison and its immutable convolution
      // assets. Do not share mutable progressive output readers.
      let reusableBase=null;
      if(settings.strategy==="integrated-reference"){
        if(!sourcePCM)throw Error("finite contribution reference requires bounded decoded input");
        const delay=secondsToFrames(predelay,kernel.sampleRate);
        const schedule=validateContributionSchedule(settings.contribution,{
          sourceFrames:framesOf(sourcePCM),sampleRate:kernel.sampleRate,delay});
        const cancel=()=>spectralWorker.cancel();
        signal.addEventListener("abort",cancel,{once:true});
        try{
          abort(signal);
          const wet=await spectralWorker.renderContribution(kernel,sourcePCM,{schedule,delay});
          abort(signal);
          session=createContributionReferenceSession(sourcePCM,kernel,schedule,wet,{delay});
        }finally{signal.removeEventListener("abort",cancel);}
      }else{
        // Both independent Wet strategies use the same normal reference.
        // Prepare only the Wet needed for the selected route; keep the
        // comparison coordinate and accepted Dry buffer across switches.
        const requiredMode=["wet-buffer","wet-spectral"].includes(settings.strategy)?"normal":settings.strategy;
        const baseSession=reuseFinite?previous.baseSession:reader?
          createProgressiveSession(reader,effectiveKernel,{predelay,irWindowSettings:croppedReverse?undefined:irWindow,processingRate:ctx.sampleRate}):
          await prepareComparison(sourcePCM,effectiveKernel,{predelay,irWindow:croppedReverse?undefined:irWindow,requiredMode,boundedAlignment:true,
            prepareSelectedWet:deferWet?(selectedKernel,{interval,delay,channelCount})=>{
              lazyWet=createLazyFiniteWet(sourcePCM,selectedKernel,{interval,delay,channelCount});
              return lazyWet;
            }:null});
        session=baseSession;
        if(reuseFinite&&baseSession.requiredMode!==requiredMode)
          session=await baseSession.withMode(requiredMode,irWindow);
        else if(reuseFinite&&previous.settings.range!==range)
          session=await baseSession.withIRWindow(irWindow??{start:0,duration:.1,calibration:"natural"});
        reusableBase=session;
      }
      let reconstructed=null;
      if(settings.strategy==="ir-spectral"){
        const n=framesOf(kernel),sp=settings.spectral;
        const start=range?.start??0,end=range?.end??n;
        const reference=sp.reference??(sp.rate<0?end-1:start);
        const outputFrames=sp.outputFrames??(sp.rate!==0&&sp.boundary==="zero"?
          finiteIRScanFrames({startFrame:reference,speed:sp.rate,loopStartFrame:start,loopEndFrame:end}):n);
        const params={startFrame:reference,speed:sp.rate,outputFrames,boundary:sp.boundary,
          loopStartFrame:start,loopEndFrame:end,fftFrames:sp.fftFrames,hopFrames:sp.hopFrames,
          phaseLock:sp.phaseLock,calibration:"natural"};
        const cancel=()=>spectralWorker.cancel();
        signal.addEventListener("abort",cancel,{once:true});
        try{
          abort(signal);
          session=await session.withIRSpectral(params,async(ir,settings)=>{
            reconstructed=await spectralWorker.render(ir,settings);return reconstructed;
          });
        }finally{signal.removeEventListener("abort",cancel);}
      }
      abort(signal);
      let disposed=false;
      const mode=settings.strategy;
      const independentWet=["wet-buffer","wet-spectral"].includes(mode);
      if(independentWet&&reader&&predelay>60)throw Error("constructed Wet delay exceeds the shared reader capability");
      // A window's range and original IR are material properties. The
      // actual rendered comparison timeline may have a signed origin.
      const timeline=session.progressive?session.outputFor(mode).timeline:session.timeline;
      const series={
        source:{pcm:sourcePCM??reader,domain:"source",origin:0},
        ir:{pcm:kernel,domain:"ir",origin:0}
      };
      if(!session.progressive){
        series.dry={pcm:session.signals.dry,domain:"comparison",origin:timeline.start};
        series.wet={pcm:session.signals[independentWet?"normal":mode],domain:"comparison",origin:timeline.start,
          ...(lazyWet?{basis:"material-reference"}:{})};
      }
      if(reconstructed)series["reconstructed-ir"]={pcm:reconstructed,domain:"reconstructed-ir",origin:0};
      // The finite comparison exposes the same signed Dry/Wet timeline
      // through bounded readers. Feed that clock through the existing
      // single-reader live graph; keep the prepared Wet support as oracle.
      const positiveIR=predelay>=0&&predelay<=60&&["normal","ir-window","ir-spectral"].includes(mode);
      // The existing bridge/history and kernel-rate adapter own conversion.
      // Keep the comparison coordinate at the material rate.
      const liveFinite=!reader&&positiveIR;
      const liveProgressive=!!reader&&positiveIR;
      const liveKernel=liveFinite||liveProgressive||independentWet&&reader?(mode==="ir-window"?session.irWindowKernel:mode==="ir-spectral"?reconstructed:kernel):null;
      // Long-source audition uses the same comparison clock through the
      // actual Wet tail. This borrowed, zero-padded reader does not own the
      // original decoder. The separate reference Wet reader is lazy and
      // low-priority, never the playback branch or an output tap.
      const alignedDry=liveProgressive||independentWet&&reader?createProgressiveShiftedSourceReader(reader,{
        originFrame:timeline.start,outputFrames:timeline.length}):null;
      let wetPromise=null,wetReference=null;
      if(alignedDry){
        series.dry={pcm:alignedDry,domain:"comparison",origin:timeline.start,basis:"material-reference"};
        // Constructed Wet and its inspection use the same bounded reader.
        // Negative placement shifts the comparison origin; its Wet starts at
        // that origin, with zero padding if Dry extends beyond the Wet end.
        const ensureWet=async()=>{
          if(disposed)throw Error("session disposed");
          if(!wetPromise)wetPromise=createProgressiveWetPCMReader(reader,liveKernel,{
            predelaySeconds:Math.max(0,predelay),processingRate:reader.sampleRate,maxCachedWindows:2
          }).then(value=>{
            if(disposed){value.dispose();throw Error("session disposed");}
            if(value.sourceFrames!==timeline.length){
              if(!independentWet||timeline.start>=0||value.sourceFrames>timeline.length){
                value.dispose();throw Error("Wet reference coordinate mismatch");
              }
              value=createProgressivePaddedReader(value,{outputFrames:timeline.length});
            }
            wetReference=value;return value;
          }).catch(error=>{wetPromise=null;throw error;});
          return wetPromise;
        };
        const readWet=async(start,frames,options)=>{
          const wet=await ensureWet();
          if(disposed)throw Error("session disposed");
          return wet.read(start,frames,options);
        };
        series.wet={pcm:Object.freeze({sourceFrames:timeline.length,sampleRate:timeline.sampleRate,
          channelCount:Math.max(reader.channelCount,liveKernel.channels.length),windowFrames:SOURCE_WINDOW_FRAMES,
          maxReadFrames:reader.maxReadFrames??SOURCE_WINDOW_FRAMES,read:readWet}),
          domain:"comparison",origin:timeline.start,basis:independentWet?"constructed-wet":"material-reference"};
      }
      // For precomputed signed playback, the accepted session already owns
      // the bounded convolution cache. Inspect that unmixed Wet rather than
      // constructing a second renderer or changing the route's mix.
      if(reader&&!independentWet&&(mode==="reverse"||predelay<0)){
        const referenceDry=createProgressiveShiftedSourceReader(reader,{
          originFrame:timeline.start,outputFrames:timeline.length});
        series.dry={pcm:referenceDry,domain:"comparison",origin:timeline.start,basis:"material-reference"};
        series.wet={pcm:Object.freeze({sourceFrames:timeline.length,sampleRate:timeline.sampleRate,
          channelCount:Math.max(reader.channelCount,kernel.channels.length),
          maxReadFrames:reader.maxReadFrames??SOURCE_WINDOW_FRAMES,
          read:(start,count,options)=>session.readWetReference(mode,start,count,options)}),
          domain:"comparison",origin:timeline.start,basis:"material-reference"};
      }
      const dryReader=liveFinite?series.dry.pcm:null;
      const liveMix=liveFinite||liveProgressive||independentWet;
      return {timeline,progressive:!!reader,liveMix,independentWet,source:meta(sourcePCM??reader,"source"),ir:meta(kernel,"ir"),
        series,mode,settings,kernel,sourcePCM,sourceReader:reader,baseSession:reusableBase,
        spectral:mode==="ir-spectral"?{...session.irSpectral}:null,
        contribution:session.contribution??null,
        irRange:mode==="reverse"?(range??{axis:"ir",start:0,end:framesOf(kernel),sampleRate:kernel.sampleRate}):
          {axis:"ir",start:mode==="ir-spectral"?session.irSpectral.loopStartFrame:session.irWindow.startFrame,
          end:mode==="ir-spectral"?session.irSpectral.loopEndFrame:session.irWindow.endFrame,sampleRate:kernel.sampleRate},
        async createRoute(mix,onState,{normalCalibrationFrame=0}={}){
          if(disposed)throw Error("session disposed");
          const solo=mix.bypass?"dry":mix.solo;
          if(independentWet&&mix.calibration!=="natural")throw Error("independent Wet time currently uses natural Mix");
          let selected=independentWet?(reader?{source:alignedDry,sourceFrames:timeline.length,sampleRate:timeline.sampleRate,origin:timeline.start}:session.signals.dry):liveFinite&&mix.calibration==="natural"?
            {source:dryReader,sourceFrames:timeline.length,sampleRate:timeline.sampleRate,
              mode:"normal",ir:liveKernel,mix:mix.wet,solo,
              predelay:secondsToFrames(predelay,timeline.sampleRate)/timeline.sampleRate,wetCalibrationScale:1}:
            await session.select(mode,mix.wet,solo,{normalCalibration:mix.calibration,normalCalibrationFrame});
          if(alignedDry&&!independentWet)selected={...selected,source:alignedDry,sourceFrames:timeline.length,wetOutputFrames:timeline.length};
           // Actual current-input graph only; not signed or precomputed PCM.
           if(positiveIR&&mix.calibration==="natural"&&selected.source&&["normal","ir-window"].includes(selected.mode))
             selected={...selected,sourceTime:true};
          const wetSignal=independentWet?(reader?{source:series.wet.pcm,sourceFrames:timeline.length,sampleRate:timeline.sampleRate,origin:timeline.start}:session.signals.normal):null;
          const player=createPreviewPlayer(ctx,{onState,sharedOutput:output});
          try{
            if(!await player.load(selected,session.gain.applied*(selected.playbackGainScale??1),{frame:0,resume:false,reset:true,...(independentWet?{scrub:{wet:wetSignal,mode,mix:mix.wet,solo,calibration:"natural",sourceProcessingMode:"pv"}}:{})}))
              throw Error("audio route was not accepted");
            return player;
          }catch(e){player.dispose();throw e;}
        },
        dispose(){if(disposed)return;disposed=true;wetReference?.dispose();lazyWet?.dispose();session.dispose?.();reader?.dispose();}
      };
    }catch(e){lazyWet?.dispose();session?.dispose?.();reader?.dispose();throw e;}
  }
  async function dispose(){
    if(closed)return;closed=true;router?.dispose();mediaBinding?.dispose();output?.dispose();
    spectralWorker.dispose();if(ctx&&ctx.state!=="closed")await ctx.close();
  }
  return {initialize,activate,prepare,dispose,bindTransport,updateOutput,outputState,sampleRate:SAMPLE_RATE};
}

// One bundle owns its finite material reference. The immutable input is
// borrowed, while the existing bounded Wet cache is opened only on read.
function createLazyFiniteWet(input,kernel,{interval,delay,channelCount}){
  const source=createFiniteAlignedReader(input,{start:0,end:framesOf(input),
    channelCount:input.channels.length});
  let pending=null,owned=null,disposed=false;
  const sourceFrames=framesOf(input)+framesOf(kernel)-1+delay;
  async function getReader(){
    if(disposed)throw Error("session disposed");
    if(!pending)pending=createProgressiveWetPCMReader(source,kernel,{
      predelaySeconds:delay/input.sampleRate,processingRate:input.sampleRate,maxCachedWindows:2
    }).then(value=>{
      if(disposed){value.dispose();throw Error("session disposed");}
      if(value.sourceFrames!==sourceFrames){value.dispose();throw Error("Wet reference coordinate mismatch");}
      owned=value;return value;
    }).catch(error=>{pending=null;throw error;});
    return pending;
  }
  const raw={sourceFrames,channelCount,sampleRate:input.sampleRate,maxReadFrames:source.maxReadFrames,
    async read(start,frames,options){
      const reader=await getReader();
      if(disposed)throw Error("session disposed");
      const block=await reader.read(start,frames,options);
      if(disposed)throw Error("session disposed");
      return block;
    }};
  const shifted=createProgressiveShiftedSourceReader(raw,{originFrame:interval.start,
    outputFrames:interval.end-interval.start,channelCount});
  return Object.freeze({...shifted,source:shifted,origin:interval.start,
    dispose(){if(disposed)return;disposed=true;owned?.dispose();}});
}

export function describeSeries(bundle,name){
  const series=bundle?.series?.[name];return series?{...meta(series.pcm,series.domain,series.origin),
    basis:series.basis??"prepared-material",bounded:!series.pcm.channels}:null;
}
export async function readSeries(bundle,name,{start,frames}){
  const series=bundle?.series?.[name];
  if(!series)throw Error("series unavailable");
  const pcm=series.pcm;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(frames)||start<0||frames<1||frames>65536||start+frames>framesOf(pcm))
    throw RangeError("invalid bounded PCM window");
  // Borrow the finite view only inside this function. The final owned copy
  // protects both decoded material and any bounded reader's cached window.
  const result=pcm.channels?{startFrame:start,channels:pcm.channels.map(c=>c.subarray(start,start+frames))}:
    await pcm.read(start,frames,{priority:"waveform"});
  if(result?.startFrame!==start||result.channels?.length!==(pcm.channelCount??pcm.channels.length)||
    !result.channels.every(c=>c instanceof Float32Array&&c.length===frames))
    throw Error("PCM window unavailable");
  return {...describeSeries(bundle,name),startFrame:start,channels:result.channels.map(c=>c.slice())};
}
// The existing analyzer owns Hann coefficients and FFT scratch. All measure
// calls below are synchronous; each result owns its own dB array. Keep one
// bounded configuration, not a cache of PCM or stale measurement results.
let spectrumAnalyzer=null;
function spectrumFor(sampleRate,fftFrames){
  if(spectrumAnalyzer?.sampleRate!==sampleRate||spectrumAnalyzer.fftFrames!==fftFrames)
    spectrumAnalyzer=createPCMSpectrum({sampleRate,fftFrames});
  return spectrumAnalyzer;
}
// Measurement never exposes its PCM to callers: use the immutable finite
// signal directly or one bounded reader window. The public readWave API
// retains its defensive copy. Overlapping FFT windows share the same read.
async function measureCenters(bundle,name,m,centers,fftFrames){
  const pcm=bundle.series[name].pcm,results=[];
  const startOf=center=>Math.max(0,center-fftFrames/2);
  const endOf=center=>Math.min(m.frames,center+fftFrames/2);
  for(let first=0;first<centers.length;){
    let after=first+1,start=startOf(centers[first]),end=endOf(centers[first]);
    if(pcm.channels)after=centers.length;
    else while(after<centers.length&&startOf(centers[after])<=end&&
      endOf(centers[after])-start<=Math.min(65536,pcm.maxReadFrames??65536)){
      end=endOf(centers[after]);after++;
    }
    const window=pcm.channels?{startFrame:0,channels:pcm.channels}:await pcm.read(start,end-start,{priority:"waveform"});
    if(window?.startFrame!==(pcm.channels?0:start)||window.channels?.length!==m.channels||
      !window.channels.every(c=>c instanceof Float32Array&&c.length===(pcm.channels?m.frames:end-start)))
      throw Error("PCM window unavailable");
    const analyzer=spectrumFor(m.sampleRate,fftFrames);
    for(let i=first;i<after;i++)results.push(analyzer.measure({channels:window.channels,centerFrame:centers[i],sourceFrames:m.frames,offset:window.startFrame}));
    first=after;
  }
  return results;
}
export async function measureSeries(bundle,name,{centerFrame,fftFrames=2048}){
  const m=describeSeries(bundle,name);
  if(!m||!Number.isSafeInteger(centerFrame)||centerFrame<0||centerFrame>=m.frames)throw RangeError("invalid analysis position");
  spectrumFor(m.sampleRate,fftFrames); // validate FFT before any read
  return (await measureCenters(bundle,name,m,[centerFrame],fftFrames))[0];
}

// Bounded slices of the applied PCM series; no full-file STFT or simulated output.
export async function measureSpectrogram(bundle,name,{start,end,columns=128,columnStart=0,columnCount=Math.min(4,columns-columnStart),fftFrames=2048}){
  const m=describeSeries(bundle,name);
  if(!m||![start,end,columns,columnStart,columnCount].every(Number.isSafeInteger)||start<0||end>m.frames||end<=start||columns<1||columns>Math.min(128,end-start)||columnStart<0||columnCount<1||columnCount>4||columnStart+columnCount>columns)
    throw RangeError("invalid bounded spectrogram slice");
  spectrumFor(m.sampleRate,fftFrames);
  const centers=Array.from({length:columnCount},(_,i)=>Math.min(end-1,start+Math.floor((columnStart+i+.5)*(end-start)/columns)));
  const results=await measureCenters(bundle,name,m,centers,fftFrames);
  return {...m,start,end,columns,columnStart,results};
}

// Observe the existing post-protection L/R taps. This is an output-context
// snapshot, not a source/IR/Wet material window or physical speaker capture.
// Synchronous observation; only levels and the analyzer's independently
// owned dB array escape. One bounded scratch pair serves all current taps.
let tapScratch=null;
function measureStereoTaps(taps,{spectrum=false}={}){
  if(!Array.isArray(taps)||taps.length!==2)return null;
  const sampleRate=taps[0].context.sampleRate,frames=taps[0].fftSize;
  if(taps.some(t=>t.context!==taps[0].context||t.fftSize!==frames))return null;
  if(tapScratch?.[0].length!==frames)tapScratch=[new Float32Array(frames),new Float32Array(frames)];
  const channels=tapScratch;
  const levels=channels.map((c,index)=>{
    taps[index].getFloatTimeDomainData(c);
    let peak=0,sum=0;
    for(const v of c){
      if(!Number.isFinite(v))throw Error("nonfinite output measurement");
      peak=Math.max(peak,Math.abs(v));sum+=v*v;
    }
    return {peak,rms:Math.sqrt(sum/c.length)};
  });
  return {sampleRate,frames,contextTime:taps[0].context.currentTime,levels,
    spectrum:spectrum?spectrumFor(sampleRate,frames).measure({channels,centerFrame:frames/2}):null};
}
export function measureAuditionOutput(player,options={}){
  const data=measureStereoTaps(player?.getOutputAnalysers?.(),options);
  return data?{basis:"post-protection-webaudio",...data}:null;
}
// Actual branch gain output, before route/master/protection; not material
// reconstruction or a separation of an already mixed PCM stream.
export function measureAuditionBranches(player,options={}){
  const taps=player?.getBranchAnalysers?.();
  if(!taps)return null;
  const dry=measureStereoTaps(taps.dry,options),wet=measureStereoTaps(taps.wet,options);
  if(!dry||!wet||dry.sampleRate!==wet.sampleRate||dry.frames!==wet.frames)return null;
  return {basis:"post-branch-mix-pre-master-webaudio",sampleRate:dry.sampleRate,frames:dry.frames,dry,wet};
}
