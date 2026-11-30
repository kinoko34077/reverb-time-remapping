import {makeSource,makeIR,readLocalAudio} from "../src/materials.mjs";
import {prepareComparison} from "../src/comparison-session.mjs";
import {createPreviewPlayer} from "../src/preview-player.mjs";
import {createIRSpectralWorker} from "../src/ir-spectral-worker.mjs";
import {isScrubMode} from "../src/scrub-pair.mjs";
import {secondsToFrames} from "../src/convolution.mjs";
import {createWetMixBinding,mountWetMixField} from "../src/wet-mix.mjs";
import {createSourceWaveView} from "./source-wave-view.mjs";
import {createIRWaveView} from "./ir-wave-view.mjs";
import {spectralSelection,editSpectralSelection,editSharedIRSelection} from "./ir-selection.mjs";
import {routeFactors,routeFromFactors,restoreWetRoute} from "./operation-route.mjs";
import {createWetWaveView} from "./wet-wave-view.mjs";
import {editAxisRange} from "./axis-range.mjs";
import {createDigitWheelPicker} from "../shared/fw/digit-wheel-picker.mjs";
import {createOutputSpectrumView} from "./output-spectrum-view.mjs";
import {createMaterialSpectrumView} from "./material-spectrum-view.mjs";
import {createMaterialSpectrogramView} from "./material-spectrogram-view.mjs";
import {openProgressiveMaterial,estimatePreparedComparisonBytes,resamplePCM} from "../src/progressive-material.mjs";
import {createProgressiveSession} from "../src/progressive-session.mjs";
const $=id=>document.getElementById(id);
const workspaceB=document.body.dataset.uiVersion==="b";
let initialPlayRequested=false;
let lastIRNonzeroSpeed=1,wetMoveDraft=null;
let bIRSelection=null;
const irSpeedField=$("ir-spectral-speed");
let ctx,player,session,mode="normal",appliedMode="normal",busy=false,seeking=false,sourceFile=null,irFile=null;
let previousGeneratedSource="impulse";
let sourceFileRevision=0,preparationRevision=0,preparationWork=null,queuedPreparation=null;
const fileReadRevision={source:0,ir:0};
const nativeSourceCache=new WeakMap();
let activeWaveSource=null,activeSourceReader=null,activeIRSource=null,activeIRKey=null;
let appliedSourceKey=null,appliedSourceType="impulse",stopRevision=0,wetApplyTimer=null;
let explicitStopIntent=false,stopping=false,activeTimeline=null;
const status=$("status"),seek=$("seek"),transportState=$("transport-state");
const outputSpectrum=createOutputSpectrumView({canvas:$("output-spectrum"),summary:$("output-spectrum-summary")});
const materialSpectrum=workspaceB?createMaterialSpectrumView({canvas:$("material-spectrum"),summary:$("material-spectrum-summary"),measurement:$("material-spectrum-measurement")}):null;
const materialSpectrogram=workspaceB?createMaterialSpectrogramView({canvas:$("material-spectrogram"),summary:$("material-spectrogram-summary"),measurement:$("material-spectrogram-measurement"),details:$("spectrogram-details")}):null;
function syncMaterialSpectrogram(){
  if(!materialSpectrogram)return;
  const target=$("spectrogram-target").value,selected=$("spectrogram-scope").value==="selection";
  const wetMode=isScrubMode(appliedMode)?"normal":appliedMode;
  const pcm=target==="ir"?activeIRSource:appliedMode==="dry"?null:session?.signals?.[wetMode];
  const length=pcm?.channels?.[0]?.length??0;
  const range=target==="ir"&&["ir-window","ir-spectral"].includes(appliedMode)&&session?irWaveRange():
    target==="wet"&&isScrubMode(appliedMode)?player?.state.axes?.wet:null;
  const start=range?.start??range?.rangeStartFrame,end=range?.end??range?.rangeEndFrame;
  const useSelection=selected&&Number.isFinite(start)&&Number.isFinite(end)&&end>start;
  const label=target==="ir"?"原IR":isScrubMode(appliedMode)?"Wet素材（変速前）":"準備済みWet";
  materialSpectrogram.update({pcm,start:useSelection?start:0,end:useSelection?end:length,
    origin:target==="ir"?0:session?.interval?.start??0,
    label:label+(useSelection?" / 選択区間":" / 全体"),
    reason:!session?"未準備":target==="wet"&&appliedMode==="dry"?"バイパス中：Wetなし":"この経路のWet計測は未対応"});
}
if(workspaceB)for(const id of ["spectrogram-target","spectrogram-scope"])$(id).onchange=syncMaterialSpectrogram;
let savedAxes={};const dragging=new Set();
let pendingWave=null,waveSeekWork=false,pendingWetWave=null,wetWaveSeekWork=false,waveGestureStart=null;
function startWaveGesturePlayback(axis){
  if(!player||player.state.running)return Promise.resolve();
  if(!waveGestureStart){
    const target=player;
    const work=Promise.resolve().then(()=>target.play()).then(started=>{
      if(!started)throw Error("波形試聴を開始できません");
      if(!target.isWaveGestureActive(axis))return target.pause();
    }).finally(()=>{if(waveGestureStart===work)waveGestureStart=null;});
    waveGestureStart=work;
  }
  return waveGestureStart;
}
const wave=createSourceWaveView({
  getFrame:()=>isScrubMode(appliedMode)?player?.state.axes?.source?.frame??0:player?.state.position??0,
  getRange:()=>isScrubMode(appliedMode)?player?.state.axes?.source:null,
  onSeek:frame=>{if(!session)return;pendingWave={session,mode:appliedMode,frame};pumpWave();},
  onRange:(edge,frame)=>{
    if(!session||!isScrubMode(appliedMode))return;
    pendingWave={session,mode:appliedMode,edge,frame};pumpWave();
  },
  onGestureState:active=>{if(active)player?.beginWaveGesture("source");},
  onScrubMotion:(speed,phase,frame)=>{
    if(!session)return;
    if(phase==="move"&&!player?.state.running)
      void startWaveGesturePlayback("source").catch(error=>message("波形試聴を開始できません: "+error.message));
    // A tap queues its discrete seek before pointer-up reports cancellation.
    // Keep that seek when the preceding hold transaction is still in flight.
    if(phase==="cancel"&&pendingWave?.session===session&&pendingWave.mode===appliedMode&&!pendingWave.phase)return;
    pendingWave={session,mode:appliedMode,frame,speed,phase};pumpWave();
  }
});
const wetWave=createWetWaveView({
  getFrame:()=>player?.state.axes?.wet?.frame??0,
  getRange:()=>isScrubMode(appliedMode)?player?.state.axes?.wet:null,
  onSeek:frame=>{if(!session)return;pendingWetWave={session,mode:appliedMode,frame};pumpWetWave();},
  onRange:(edge,frame)=>{
    if(!session||!isScrubMode(appliedMode))return;
    pendingWetWave={session,mode:appliedMode,edge,frame};pumpWetWave();
  },
  onGestureState:active=>{if(active)player?.beginWaveGesture("wet");},
  onScrubMotion:(speed,phase,frame)=>{
    if(!session)return;
    if(phase==="move"&&!player?.state.running)
      void startWaveGesturePlayback("wet").catch(error=>message("Wet波形試聴を開始できません: "+error.message));
    // Preserve a tap seek queued just before the editor's cancel callback.
    if(phase==="cancel"&&pendingWetWave?.session===session&&pendingWetWave.mode===appliedMode&&!pendingWetWave.phase)return;
    pendingWetWave={session,mode:appliedMode,frame,speed,phase};pumpWetWave();
  }
});
const irWave=createIRWaveView({
  getWindow:irWaveRange,
  getReference:()=>appliedMode==="ir-spectral"?bIRSelection?.reference??irWaveRange().start:irWaveRange().start,
  canEdit:()=>!!session&&(!busy||windowApplying)&&["ir-window","ir-spectral"].includes(appliedMode),
  onStart:deltaSeconds=>{
    if(workspaceB&&bIRSelection)return editBIRRange({deltaSeconds});
    if(appliedMode==="ir-spectral")return editSpectralWave({deltaSeconds});
    const rate=session?.irSampleRate??session?.ir?.sampleRate??48000;
    const frames=session?.irFrames??session?.ir?.channels?.[0]?.length??0;
    const current=Math.round(readNumber("ir-window-start")*rate/1000);
    const start=Math.max(0,Math.min(Math.max(0,frames-1),current+Math.round(deltaSeconds*rate)));
    $("ir-window-start").value=String(start*1000/rate);
    requestWindow();
  },
  onEdge:(edge,frame)=>{
    if(workspaceB&&bIRSelection)return editBIRRange({edge,frame});
    if(appliedMode==="ir-spectral")return editSpectralWave({edge,frame});
    const rate=session?.irSampleRate??session?.ir?.sampleRate??48000;
    const frames=session?.irFrames??session?.ir?.channels?.[0]?.length??0;
    const range=irWaveRange();
    if(edge==="a"){
      const start=Math.max(0,Math.min(Math.max(0,frames-1),Math.min(frame,range.end-1)));
      $("ir-window-start").value=String(start*1000/rate);
      $("ir-window-length").value=String((range.end-start)*1000/rate);
    }else if(edge==="b"){
      const end=Math.max(range.start+1,Math.min(frames,frame));
      $("ir-window-length").value=String((end-range.start)*1000/rate);
    }
    requestWindow();
  }
});
function irWaveRange(){
  if(workspaceB&&bIRSelection)return {start:bIRSelection.start,end:bIRSelection.end};
  const rate=session?.irSampleRate??session?.ir?.sampleRate??48000;
  const frames=session?.irFrames??session?.ir?.channels?.[0]?.length??0;
  if(appliedMode==="ir-spectral"){
    const {start,end}=spectralWaveSelection(rate,frames);return {start,end};
  }
  const start=Math.max(0,Math.min(Math.max(0,frames-1),Math.round(Number($("ir-window-start").value||0)*rate/1000)));
  const length=Math.max(1,Math.round(Number($("ir-window-length").value||1)*rate/1000));
  return {start,end:Math.min(frames,start+length)};
}
function spectralWaveSelection(rate,frames){
  const frame=id=>Math.round(Number($(id).value||0)*rate/1000);
  return spectralSelection({frames,start:frame("ir-spectral-range-start"),
    end:frame("ir-spectral-range-end"),reference:frame("ir-spectral-start"),
    looping:$("ir-spectral-boundary").value!=="zero"});
}
function writeSpectralSelection(next,rate){
  const ms=value=>String(value*1000/rate);
  if(workspaceB){
    bIRSelection=Object.freeze({...next});
    $("ir-window-start").value=ms(next.start);
    $("ir-window-scrub").value=ms(next.start);
    $("ir-window-length").value=ms(next.end-next.start);
  }
  $("ir-spectral-range-start").value=ms(next.start);
  $("ir-spectral-range-end").value=ms(next.end);
  $("ir-spectral-start").value=ms(next.reference);
  $("ir-spectral-scrub").value=ms(next.reference);
}
function editBIRRange({deltaSeconds,delta,edge,frame}){
  if(!bIRSelection||!session)return;
  const rate=session.irSampleRate??session.sampleRate;
  const next=editSharedIRSelection(bIRSelection,{edge,frame,delta:delta??Math.round((deltaSeconds??0)*rate)});
  writeSpectralSelection(next,rate);
  requestWindow(appliedMode);
}
function reconcileBWindowSelection(id){
  if(!workspaceB||!session||!bIRSelection)return;
  const rate=session.irSampleRate??session.sampleRate;
  const start=secondsToFrames(readNumber("ir-window-start")/1000,rate);
  const duration=secondsToFrames(readNumber("ir-window-length")/1000,rate);
  const current=bIRSelection;
  const next=id==="ir-window-length"?
    editSharedIRSelection(current,{edge:"b",frame:current.start+Math.max(1,duration)}):
    editSharedIRSelection(current,{delta:start-current.start});
  writeSpectralSelection(next,rate);
}
function initializeBIRSelection(next){
  if(!workspaceB)return;
  const s=next.irSpectral,w=next.irWindow;
  const spectral=appliedMode==="ir-spectral"&&s;
  const rate=next.irSampleRate??next.sampleRate;
  const selection=spectralSelection({frames:next.irFrames,
    start:spectral?s.loopStartFrame:w.startFrame,end:spectral?s.loopEndFrame:w.endFrame,
    reference:s?.startFrame??w.startFrame,looping:$("ir-spectral-boundary").value!=="zero"});
  writeSpectralSelection(selection,rate);
  showIRWaveSelection(false);
}
function reconcileBIRSelection(id){
  if(!workspaceB||!session||appliedMode!=="ir-spectral")return;
  const rate=session.irSampleRate??session.sampleRate,frames=session.irFrames;
  const start=secondsToFrames(readNumber("ir-spectral-range-start")/1000,rate);
  const end=secondsToFrames(readNumber("ir-spectral-range-end")/1000,rate);
  const reference=secondsToFrames(readNumber("ir-spectral-start")/1000,rate);
  const looping=$("ir-spectral-boundary").value!=="zero";
  let bounds={rangeStartFrame:start,rangeEndFrame:end};
  if(id==="ir-spectral-range-start")bounds=editAxisRange(bounds,"a",start,frames);
  else if(id==="ir-spectral-range-end")bounds=editAxisRange(bounds,"b",end,frames);
  writeSpectralSelection(spectralSelection({frames,start:bounds.rangeStartFrame,
    end:bounds.rangeEndFrame,reference,looping}),rate);
}
function editSpectralWave({deltaSeconds,edge,frame}){
  if(!session)return;
  const rate=session.irSampleRate??session.ir?.sampleRate??session.sampleRate;
  const selection=spectralWaveSelection(rate,session.irFrames);
  const next=editSpectralSelection(selection,{edge,frame,delta:Math.round((deltaSeconds??0)*rate)});
  writeSpectralSelection(next,rate);
  requestWindow("ir-spectral");
}
function showIRWaveSelection(requested=false){
  if(!session||!["ir-window","ir-spectral"].includes(appliedMode))return;
  const rate=session.irSampleRate??session.ir?.sampleRate??session.sampleRate;
  const range=irWaveRange(),spectral=appliedMode==="ir-spectral";
  $("ir-wave-title").textContent=spectral?"IR波形 / 反復範囲":"IR波形 / 抽出範囲";
  const inactive=spectral&&$("ir-spectral-boundary").value==="zero"?"（反復未適用）":"";
  $("ir-wave-selection").textContent=(range.start/rate*1000).toFixed(3)+" – "+
    (range.end/rate*1000).toFixed(3)+" ms"+inactive+(requested?"（要求）":"");
  irWave.refresh(true);refreshBTimeControls();syncMaterialSpectrogram();
}
async function applyWaveRange(name,edge,frame,length){
  const current=player.state.axes?.[name];
  if(!current)return;
  const next=editAxisRange(current,edge,frame,length);
  await player.configureAxis(name,next);
  const axis=player.state.axes?.[name];
  if(!axis)return;
  const seconds=value=>((activeTimeline?.start??session.interval.start)+value)/session.sampleRate;
  $(name+"-range-start").value=String(seconds(axis.rangeStartFrame));
  $(name+"-range-end").value=String(seconds(axis.rangeEndFrame));
  showAxes(player.state.axes);
}
function pumpWave(){
  if(waveSeekWork||!pendingWave)return;
  const job=pendingWave;pendingWave=null;
  if(job.session!==session||job.mode!==appliedMode){wave.refresh(true);return;}
  waveSeekWork=true;
  if(job.phase){
    void (async()=>{
      if(waveGestureStart&&(job.phase==="move"||job.phase==="hold"||job.phase==="release"))await waveGestureStart;
      if(job.session!==session||job.mode!==appliedMode)return;
      await player.waveScrub("source",job.frame,job.speed,job.phase);
      showAxes(player.state.axes);show(player.state.position);
    })().catch(error=>message("原音波形を操作できません: "+error.message))
      .finally(()=>{waveSeekWork=false;wave.refresh(true);pumpWave();});
    return;
  }
  if(busy){waveSeekWork=false;pendingWave=job;return;}
  void run(async()=>{
    if(job.edge){
      await applyWaveRange("source",job.edge,job.frame,Number($("source-seek").max)+1);
    }else if(isScrubMode(job.mode)){await player.configureAxis("source",{frame:job.frame});showAxes(player.state.axes);}
    else await player.seek(job.frame);
    show(player.state.position);
  }).finally(()=>{waveSeekWork=false;wave.refresh(true);pumpWave();});
}
function pumpWetWave(){
  if(wetWaveSeekWork||!pendingWetWave)return;
  const job=pendingWetWave;pendingWetWave=null;
  if(job.session!==session||job.mode!==appliedMode){wetWave.refresh(true);return;}
  wetWaveSeekWork=true;
  if(job.phase){
    void (async()=>{
      if(waveGestureStart&&(job.phase==="move"||job.phase==="hold"||job.phase==="release"))await waveGestureStart;
      if(job.session!==session||job.mode!==appliedMode)return;
      await player.waveScrub("wet",job.frame,job.speed,job.phase);
      showAxes(player.state.axes);show(player.state.position);
    })().catch(error=>message("Wet波形を操作できません: "+error.message))
      .finally(()=>{wetWaveSeekWork=false;wetWave.refresh(true);pumpWetWave();});
    return;
  }
  if(busy){wetWaveSeekWork=false;pendingWetWave=job;return;}
  void run(async()=>{
    if(job.session!==session||job.mode!==appliedMode)return;
    if(job.edge){
      const signal=player.state.wetSignal;
      const length=signal?.sourceFrames??signal?.channels?.[0]?.length??0;
      await applyWaveRange("wet",job.edge,job.frame,length);
    }else await player.configureAxis("wet",{frame:job.frame});
    showAxes(player.state.axes);show(player.state.position);
  }).finally(()=>{wetWaveSeekWork=false;wetWave.commit();pumpWetWave();});
}
let windowRevision=0,windowWork=null,queuedWindow=null,windowApplying=false;
const spectralWorker=createIRSpectralWorker();
const spectralFields=["ir-spectral-start","ir-spectral-speed","ir-spectral-length","ir-spectral-boundary",
  "ir-spectral-range-start","ir-spectral-range-end","ir-spectral-fft","ir-spectral-calibration","ir-spectral-scrub"];
function cancelWindowRequests(){++windowRevision;queuedWindow=null;}
function readNumber(id){
  const raw=$(id).value;
  if(!raw.trim()||!Number.isFinite(Number(raw)))throw Error("数値を入力してください: "+id);
  return Number(raw);
}
function readWindow(selection=null,rate=session?.irSampleRate??session?.sampleRate){
  return {start:selection?selection.start/rate:readNumber("ir-window-start")/1000,
    duration:selection?(selection.end-selection.start)/rate:readNumber("ir-window-length")/1000,
    calibration:$("ir-calibration").value};
}
function showWindow(next,{latest=true}={}){
  $("gain").textContent="自然レベル ×"+next.gain.applied.toFixed(4)+" / 最終出力保護 ±"+next.gain.ceiling.toFixed(1);
  const range=next.irWindow,irSampleRate=next.irSampleRate??next.sampleRate;
  $("window-range").textContent="適用IR窓: "+(range.startFrame/irSampleRate*1000).toFixed(3)+" – "+(range.endFrame/irSampleRate*1000).toFixed(3)+" ms"+(range.truncated?"（IR終端まで）":"")+
    (next.irCalibration==="compensated"?" / RMS補正 ×"+next.irScale.toFixed(3):" / 自然減衰");
  $("ir-window-scrub").max=String((next.irFrames-1)/irSampleRate*1000);
  $("ir-window-scrub").value=$("ir-window-start").value;
  if(latest)$("window-request").textContent=$("ir-window-start").value+" ms";
  if(appliedMode==="ir-window")showIRWaveSelection(!latest);
}
function readSpectral(sampleRate=session.irSampleRate??session.sampleRate,selection=null){
  const frames=id=>secondsToFrames(readNumber(id)/1000,sampleRate);
  const fftFrames=readNumber("ir-spectral-fft");
  const startFrame=selection?.reference??frames("ir-spectral-start");
  const loopStartFrame=selection?.start??frames("ir-spectral-range-start");
  const loopEndFrame=selection?.end??frames("ir-spectral-range-end");
  const speed=readNumber("ir-spectral-speed");
  if(workspaceB&&(speed<Number(irSpeedField.min)||speed>Number(irSpeedField.max)))
    throw RangeError("IR参照速度が対応範囲外です");
  return {startFrame,speed,
    outputFrames:frames("ir-spectral-length"),boundary:$("ir-spectral-boundary").value,
    loopStartFrame,loopEndFrame,
    fftFrames,hopFrames:fftFrames/8,calibration:$("ir-spectral-calibration").value};
}
function showSpectral(next,{reset=false,latest=true}={}){
  const s=next.irSpectral,ms=frame=>frame*1000/(next.irSampleRate??next.sampleRate);
  const requested=queuedWindow?.mode==="ir-spectral"?{
    start:$("ir-spectral-start").value,speed:$("ir-spectral-speed").value,
    length:$("ir-spectral-length").value,boundary:$("ir-spectral-boundary").value,
    rangeStart:$("ir-spectral-range-start").value,rangeEnd:$("ir-spectral-range-end").value,
    fft:$("ir-spectral-fft").value,calibration:$("ir-spectral-calibration").value
  }:null;
  if(reset){
    for(const id of ["ir-spectral-start","ir-spectral-scrub"])$(id).max=String(ms(next.irFrames-1));
    $("ir-spectral-range-end").max=String(ms(next.irFrames));
    $("ir-spectral-range-start").max=String(ms(next.irFrames-1));
    $("ir-spectral-start").value=requested?.start??String(ms(s.startFrame));
    $("ir-spectral-scrub").value=$("ir-spectral-start").value;
    $("ir-spectral-speed").value=requested?.speed??String(s.speed);
    $("ir-spectral-length").value=requested?.length??String(ms(s.outputFrames));
    $("ir-spectral-boundary").value=requested?.boundary??s.boundary;
    $("ir-spectral-range-start").value=requested?.rangeStart??String(ms(s.loopStartFrame));
    $("ir-spectral-range-end").value=requested?.rangeEnd??String(ms(s.loopEndFrame));
    $("ir-spectral-fft").value=requested?.fft??String(s.fftFrames);
    $("ir-spectral-calibration").value=requested?.calibration??next.irSpectralCalibration;
  }
  if(latest)$("ir-spectral-request").textContent=requested?
    "計算要求: "+requested.start+" ms / "+requested.speed+"×":"適用済み";
  $("ir-spectral-applied").textContent="適用IR: "+ms(s.startFrame).toFixed(3)+" ms / "+s.speed+"× / "+
    ms(s.outputFrames).toFixed(3)+" ms / "+s.boundary+" / "+s.algorithm+
    (next.irSpectralCalibration==="compensated"?" / RMS補正 ×"+next.irSpectralScale.toFixed(3):" / 自然減衰")+
    (s.boundary==="zero"?"":" / 反復範囲 "+ms(s.loopStartFrame).toFixed(3)+" – "+ms(s.loopEndFrame).toFixed(3)+" ms");
  if(appliedMode==="ir-spectral")showIRWaveSelection(!!requested||!latest);
}
function initializeProgressiveSpectralControls(next){
  const rate=next.irSampleRate??next.sampleRate;
  const endMs=next.irFrames*1000/rate;
  const lastMs=Math.max(0,(next.irFrames-1)*1000/rate);
  $("ir-spectral-start").max=String(lastMs);
  $("ir-spectral-scrub").max=String(lastMs);
  $("ir-spectral-start").value="0";
  $("ir-spectral-scrub").value="0";
  $("ir-spectral-range-start").max=String(lastMs);
  $("ir-spectral-range-start").value="0";
  $("ir-spectral-range-end").max=String(endMs);
  $("ir-spectral-range-end").value=String(endMs);
  $("ir-spectral-request").textContent="—";
  $("ir-spectral-applied").textContent="IR未合成 / 参照範囲を初期化";
}
function requestWindow(kind="ir-window"){
  if(!session||mode!==kind)return;
  try{
    const selection=workspaceB?bIRSelection:null;
    const settings=kind==="ir-spectral"?readSpectral(undefined,selection):readWindow(selection);
    if(workspaceB&&kind==="ir-spectral"&&settings.speed!==0)lastIRNonzeroSpeed=settings.speed;
    queuedWindow={revision:++windowRevision,settings,mode:kind};
    showIRWaveSelection(true);
    if(kind==="ir-window")$("window-request").textContent=(settings.start*1000).toFixed(3)+" ms（要求）";
    else $("ir-spectral-request").textContent="計算要求: "+$("ir-spectral-start").value+" ms / "+settings.speed+"×";
    message((kind==="ir-spectral"?"IR再合成":"IR窓")+"を計算中…（旧音を維持）");
    pumpWindow();
  }catch(error){cancelWindowRequests();message("IRを更新できません: "+error.message);}
}
function pumpWindow(){
  if(busy||preparationWork||queuedPreparation||windowWork||!queuedWindow)return;
  const job=queuedWindow;queuedWindow=null;
  windowWork=(async()=>{
    try{
      const base=session;
      const next=job.mode==="ir-spectral"?
        await base.withIRSpectral(job.settings,spectralWorker.render):
        await base.withIRWindow(job.settings);
      if(job.revision!==windowRevision||mode!==job.mode)return;
      if(busy){if(!queuedWindow)queuedWindow=job;return;}
      windowApplying=true;
      try{
        await run(async()=>{
          if(job.revision!==windowRevision||mode!==job.mode)return;
          const selected=await next.select(mode,binding.value,$("solo").value,
            {normalCalibration:$("normal-calibration").value,normalCalibrationFrame:player.state.position});
          const accepted=await player.load(selected,next.gain.applied*(selected.playbackGainScale??1),{crossfade:true});
          if(!accepted)return;
          session=next;if(base!==next)base.dispose?.();pendingWave=null;syncComparisonRange(next);
          wave.setInterval({interval:activeTimeline});
          showWindow(next,{latest:job.mode==="ir-window"&&job.revision===windowRevision});
          if(!next.progressive)showSpectral(next,{latest:job.mode==="ir-spectral"&&job.revision===windowRevision});show(player.state.position);
          if(job.mode==="ir-spectral")showSpectral(next,{latest:job.revision===windowRevision});
          if(job.revision===windowRevision)message(job.mode==="ir-spectral"?"IR再合成を適用":"IR窓を適用: "+next.irCalibration);
        });
      }finally{windowApplying=false;controls();}
    }catch(error){if(job.revision===windowRevision)message((job.mode==="ir-spectral"?"IR再合成":"IR窓")+"を更新できません: "+error.message);}
  })().finally(()=>{windowWork=null;pumpWindow();pumpPreparation();});
}
function showAxes(axes){
  if(!axes||!session)return;
  for(const name of ["source","wet"]){
    const axis=axes[name];if(!axis)continue;
    savedAxes[name]={frame:Math.round(axis.frame),speed:axis.speed,repeat:axis.repeat,
      rangeStartFrame:axis.rangeStartFrame,rangeEndFrame:axis.rangeEndFrame,loopStyle:axis.loopStyle,returning:axis.returning};
    const seconds=frame=>((activeTimeline?.start??session.interval.start)+frame)/session.sampleRate;
    $(name+"-range-applied").textContent=(axis.repeat?(axis.loopStyle==="pingpong"?"往復中: ":"反復中: "):"反復範囲: ")+
      seconds(axis.rangeStartFrame).toFixed(4)+" – "+seconds(axis.rangeEndFrame).toFixed(4)+" s";
    if(!dragging.has(name)){
      $(name+"-seek").value=String(Math.round(axis.frame));
      $(name+"-position").textContent=seconds(axis.frame).toFixed(3)+" s";
    }
  }
  refreshBTimeControls();syncMaterialSpectrogram();
}
function showCalibration(value){
  if(!value)return;
  $("wet-calibration-applied").textContent=!value.available?"長尺Wet: 自然減衰（補正なし）":value.mode==="compensated"?
    "Wet補正目標 ×"+value.targetScale.toFixed(3):"Wet自然減衰 ×1";
}
function message(s){status.textContent=s;}
const abModes={a:"dry",b:"normal"};
let lastWetMode="normal";
const factorIds=["processing-target","processing-strategy","processing-placement"];
function wetAxisFrames(){
  const signal=player?.state.wetSignal;
  return signal?.sourceFrames??signal?.channels?.[0]?.length??0;
}
function refreshBTimeControls(){
  if(!workspaceB)return;
  const speed=Number(irSpeedField.value);
  if(Number.isFinite(speed))$("ir-speed-rail").value=String(speed);
  const isIR=["ir-window","ir-spectral"].includes(appliedMode);
  const irRange=isIR&&session?irWaveRange():null;
  const irMove=$("ir-range-move");
  irMove.disabled=!irRange||busy&&!windowApplying;
  if(irRange){irMove.max=String(Math.max(0,session.irFrames-(irRange.end-irRange.start)));irMove.value=String(irRange.start);}
  const wetMove=$("wet-range-move"),axis=player?.state.axes?.wet;
  wetMove.disabled=!isScrubMode(appliedMode)||!axis||busy;
  if(axis&&wetMoveDraft===null){
    const n=wetAxisFrames();
    wetMove.max=String(Math.max(0,n-(axis.rangeEndFrame-axis.rangeStartFrame)));
    wetMove.value=String(axis.rangeStartFrame);
  }
  for(const id of ["ir-speed-rail","ir-speed-wheel"])$(id).disabled=irSpeedField.disabled;
}
function showOperationControls(){
  const available=session?.availableModes??[];
  const bypass=appliedMode==="dry";
  const route=bypass?restoreWetRoute(lastWetMode,available):appliedMode;
  const factors=routeFactors(route);
  $("processing-target").value=factors.target;
  $("processing-strategy").value=factors.strategy;
  $("processing-placement").value=factors.placement;
  $("processing-strategy").querySelector('[value="identity"]').disabled=factors.target==="wet";
  for(const id of factorIds)$(id).disabled=busy||!session;
  $("processing-placement").disabled||=factors.target!=="input"||factors.strategy!=="identity";
  $("bypass").disabled=busy||!session||!available.includes("dry")||!restoreWetRoute(lastWetMode,available);
  $("bypass").setAttribute("aria-pressed",String(bypass));
  $("normal-reverb").disabled=busy||!available.includes("normal");
  $("normal-reverb").setAttribute("aria-pressed",String(!bypass&&appliedMode==="normal"));
  const speedEnabled=!!session&&available.includes("ir-spectral")&&(!busy||windowApplying&&appliedMode==="ir-spectral");
  for(const [id,speed] of [["ir-speed-reverse",-1],["ir-speed-hold",0],["ir-speed-forward",1]]){
    $(id).disabled=!speedEnabled;
    $(id).setAttribute("aria-pressed",String(appliedMode==="ir-spectral"&&(workspaceB?Math.sign(session?.irSpectral?.speed)===speed:session?.irSpectral?.speed===speed)));
  }
  if(workspaceB){$("ir-speed-hold").textContent=appliedMode==="ir-spectral"&&session?.irSpectral?.speed===0?"固定解除":"Freeze";}
  $("operation-current").textContent=!session?"未準備":bypass?"バイパス中":
    appliedMode==="ir-spectral"?"現在入力へのIR再合成":
    appliedMode==="wet-buffer"||appliedMode==="wet-spectral"?"合成済みWetの参照":
    appliedMode==="ir-window"?"IR抽出":appliedMode==="reverse"?"逆方向配置":"通常の残響";
}
$("detail-toggle").onclick=()=>{
  const detail=$("audition").dataset.detail!=="true";
  $("audition").dataset.detail=String(detail);
  $("operation-detail").hidden=!detail;
  $("detail-toggle").setAttribute("aria-expanded",String(detail));
  $("detail-toggle").textContent=detail?"通常モード":"詳細モード";
};
$("bypass").onclick=()=>run(async()=>{
  const next=appliedMode==="dry"?restoreWetRoute(lastWetMode,session.availableModes):"dry";
  if(next)await choose(next);
});
$("normal-reverb").onclick=()=>run(()=>choose("normal"));
for(const id of factorIds)$(id).onchange=()=>{
  // Read requested values before run() projects the applied state.
  const target=$("processing-target").value;
  let strategy=$("processing-strategy").value;
  const placement=$("processing-placement").value;
  if(target==="wet"&&strategy==="identity")strategy="spectral";
  const next=routeFromFactors({target,strategy,placement:target==="input"&&strategy==="identity"?placement:"forward"});
  void run(async()=>{
    if(!session.availableModes.includes(next))throw Error("この素材では処理方式が未対応です");
    await choose(next);
  });
};
function controls(){
  for(const id of ["source","source-file","ir","ir-file","frequency","ir-length","predelay","ir-window-start","ir-window-length","ir-calibration","prepare","wet","solo"])$(id).disabled=busy;
  for(const b of document.querySelectorAll("[data-mode]")){b.disabled=busy||!session||!session.availableModes.includes(b.dataset.mode);b.setAttribute("aria-pressed",String(b.dataset.mode===appliedMode));}
  const available=mode=>!!session&&session.availableModes.includes(mode);
  const describe=mode=>document.querySelector(`[data-mode="${mode}"]`)?.textContent.trim()??mode;
  for(const slot of ["a","b"]){
    const button=$("ab-listen-"+slot),assign=$("ab-assign-"+slot),label=slot.toUpperCase();
    button.disabled=busy||!available(abModes[slot]);
    button.textContent=`${label}: ${describe(abModes[slot])}を聴く`;
    button.setAttribute("aria-pressed",String(!!session&&appliedMode===abModes[slot]));
    assign.disabled=busy||!available(appliedMode);
  }
  $("ab-state").textContent=`${session?`現在: ${describe(appliedMode)}`:"未準備"} / A: ${describe(abModes.a)} / B: ${describe(abModes.b)}`;
  $("play").disabled=busy||(!session&&!workspaceB)||stopping||initialPlayRequested;
  for(const id of ["pause","seek"])$(id).disabled=busy||!session;
  $("stop").disabled=!session&&!initialPlayRequested;
  if($("wet-rail"))$("wet-rail").disabled=busy;
  if(workspaceB)for(const name of ["source","ir"])$("open-"+name).disabled=$(name+"-file").disabled;
  $("ir-live").hidden=appliedMode!=="ir-window";
  $("ir-wave-panel").hidden=!["ir-window","ir-spectral"].includes(appliedMode);
  $("ir-spectral-live").hidden=appliedMode!=="ir-spectral";
  for(const id of spectralFields)$(id).disabled=(busy&&!windowApplying)||!session||appliedMode!=="ir-spectral";
  showOperationControls();
  $("ir-window-scrub").disabled=(busy&&!windowApplying)||!session||appliedMode!=="ir-window";
  if(windowApplying)for(const id of ["ir-window-start","ir-window-length","ir-calibration"])$(id).disabled=false;
  $("scrub-axes").hidden=!isScrubMode(appliedMode);
  $("wet-calibration").disabled=busy||!session||!isScrubMode(appliedMode)||session.progressive;
  for(const name of ["source","wet"])for(const suffix of ["seek","speed","repeat","range-start","range-end","loop-style"])
    $(name+"-"+suffix).disabled=busy||!session||!isScrubMode(appliedMode);
  refreshBTimeControls();
  materialSpectrum?.update(session,appliedMode,player?.state.position??0,!!player?.state.running);syncMaterialSpectrogram();
}
function outputTimeline(target,nextMode){
  if(target.progressive&&nextMode==="reverse")return target.outputFor("reverse").timeline;
  if(target.progressive&&target.predelay<0)return target.outputFor(nextMode==="dry"?"normal":nextMode).timeline;
  return target.timeline;
}
function syncComparisonRange(next,{reset=false}={}){
  activeTimeline=outputTimeline(next,appliedMode);
  seek.max=String(activeTimeline.length);
  const signedOutput=next.progressive&&next.predelay<0;
  const axisTimeline=signedOutput?activeTimeline:next.timeline;
  const a=axisTimeline.timeAtFrame(0);
  for(const name of ["source","wet"]){
    const frames=signedOutput?activeTimeline.length:name==="wet"&&next.progressive?next.wetOutputFrames:next.length;
    const b=axisTimeline.timeAtFrame(frames);
    $(name+"-seek").max=String(frames-1);
    for(const suffix of ["range-start","range-end"]){
      $(name+"-"+suffix).min=String(a);$(name+"-"+suffix).max=String(b);
    }
    if(reset||!savedAxes[name]){
      $(name+"-range-start").value=String(a);$(name+"-range-end").value=String(b);
    }
  }
}
function show(frame){
  materialSpectrum?.update(session,appliedMode,frame,!!player?.state.running);
  if(!session)return;
  const timeline=activeTimeline??session.timeline;
  if(!seeking)seek.value=String(timeline.clampFrame(frame));
  $("time").textContent=timeline.timeAtFrame(frame).toFixed(3)+" s";
}
async function run(fn){
  if(busy)return;busy=true;controls();
  try{await fn();}catch(e){message("処理できません: "+e.message);}
  finally{busy=false;controls();pumpWindow();pumpWave();pumpWetWave();pumpPreparation();flushWetApply();}
}
async function audio(){
  if(!ctx){ctx=new AudioContext();player=createPreviewPlayer(ctx,{onState:s=>{
    const running=String(s.running);
    if(transportState.dataset.running!==running){
      transportState.dataset.running=running;transportState.textContent=s.running?"再生中":"停止";
    }
    if(s.error){message("再生エラー: "+s.error);return;}
    if(s.running)outputSpectrum.start(player.getOutputAnalysers());else outputSpectrum.stop();
    show(s.position);showAxes(s.axes);showCalibration(s.calibration);wave.refresh();wetWave.refresh();
    if(s.event?.type==="render-applied"&&s.event.missingFramesInBlock===0)
      status.dataset.renderApplied=String(s.event.requestId);
    if(s.event?.type==="progress")status.dataset.renderedFrames=String(s.event.renderedFrames);
  }});}
  player.setVolume(Number($("master-volume").value)/100);
  await ctx.resume();
}
const binding=createWetMixBinding();
for(const slot of ["a","b"]){
  $("ab-assign-"+slot).onclick=()=>{
    if(!session||busy||!session.availableModes.includes(appliedMode))return;
    const other=slot==="a"?"b":"a",previous=abModes[slot];
    if(appliedMode===abModes[other])abModes[other]=previous;
    abModes[slot]=appliedMode;controls();
    const describe=mode=>document.querySelector(`[data-mode="${mode}"]`)?.textContent.trim()??mode;
    message(`A/Bを更新: A ${describe(abModes.a)} / B ${describe(abModes.b)}`);
  };
  $("ab-listen-"+slot).onclick=()=>run(()=>choose(abModes[slot]));
}
let wetApplyRequested=false;
function applyLiveMix(){
  // Only an applied live graph with fixed natural/IR calibration can
  // update directly. Finite/signed readers and optional Normal calibration
  // retain their existing preparation/measurement path.
  if(!session?.progressive||busy||mode!==appliedMode||
     !["normal","ir-window","ir-spectral"].includes(appliedMode)||
     (appliedMode==="normal"&&$("normal-calibration").value!=="natural"))
    return false;
  if(!player?.setLiveMix(binding.value,$("solo").value))return false;
  wetApplyRequested=false;clearTimeout(wetApplyTimer);wetApplyTimer=null;
  message("適用: "+appliedMode+" / Wet "+(binding.value*100).toFixed(3)+"%");
  return true;
}
function scheduleWetApply(){
  if(!session)return;
  wetApplyRequested=true;
  clearTimeout(wetApplyTimer);
  wetApplyTimer=null;
  if(applyLiveMix())return;
  if(document.activeElement===$("wet"))return;
  wetApplyTimer=setTimeout(()=>{wetApplyTimer=null;flushWetApply();},120);
}
function flushWetApply(){
  if(!wetApplyRequested||busy||!session)return;
  if(applyLiveMix())return;
  if(document.activeElement===$("wet"))return;
  wetApplyRequested=false;
  void run(()=>choose(mode));
}
function applyPendingWetEdit(){if(wetApplyRequested)scheduleWetApply();}
mountWetMixField({field:$("wet"),binding,onChanged:()=>{
  if($("wet-rail"))$("wet-rail").value=String(binding.value*100);
  scheduleWetApply();
}});
if($("wet-rail"))$("wet-rail").oninput=()=>{
  binding.setCanonical(Number($("wet-rail").value)/100,{origin:"slider"});
  $("wet").value=String(binding.display(3));scheduleWetApply();
};
$("wet").addEventListener("blur",applyPendingWetEdit);
async function loadMode(target,next,options={}){
  if(isScrubMode(next)){
    const sourceFrame=options.frame!==undefined&&next!==appliedMode?options.frame:Math.round(player.state.position);
    const positions=options.positions??(options.reset?{}:{...savedAxes,
      source:{...savedAxes.source,frame:sourceFrame}});
    const mix=binding.value,solo=$("solo").value;
    const dry=target.progressive?await target.select("dry",mix,solo):target.signals.dry;
    const wet=target.progressive?await target.select(next,mix,solo):target.signals.normal;
    return await player.load(dry,target.gain.applied,{...options,
      preserveFrame:options.preserveFrame??(options.frame!==undefined&&next!==appliedMode),
      scrub:{wet,mode:next,mix,solo,calibration:$("wet-calibration").value},positions});
  }else{
    if(next==="normal"&&$("normal-calibration").value==="compensated")
      $("normal-calibration-applied").textContent="現在位置の原音とNormal Wetを計測中…";
    const selected=await target.select(next,binding.value,$("solo").value,
      {normalCalibration:$("normal-calibration").value,
        normalCalibrationFrame:options.frame??player.state.position});
    const calibration=selected.normalWetCalibration??target.normalWetCalibration;
    const applied=target.gain.applied*(selected.playbackGainScale??1);
    const accepted=await player.load(selected,applied,
      {...options,preserveFrame:options.preserveFrame??(options.frame!==undefined&&next!==appliedMode)});
    if(accepted&&next==="normal"){
      const calibrationFrame=options.frame??player.state.position;
      const timeline=target.progressive?target.outputFor("normal").timeline:target.timeline;
      $("normal-calibration-applied").textContent=$("normal-calibration").value==="natural"?
        "自然減衰 ×1":calibration?.noOverlap?"原音とWetに共通区間なし（補正なし ×1）":
          `原音RMS補正 ×${(calibration?.scale??selected.wetCalibrationScale??1).toFixed(2)} / 1秒 @ ${timeline.timeAtFrame(calibrationFrame).toFixed(1)}秒`;
    }
    return accepted;
  }
}
async function choose(next){
  if(!session)return;
  if(next!==mode){cancelWindowRequests();if(mode==="ir-spectral")spectralWorker.cancel();}
  await audio();
  let target=session;
  if(workspaceB&&bIRSelection&&next==="ir-window"){
    const settings=readWindow(bIRSelection),current=target.irWindow;
    if(current.startFrame!==bIRSelection.start||current.endFrame!==bIRSelection.end||
       target.irCalibration!==settings.calibration){
      message("IR抽出を更新中…（旧音を維持）");
      target=await target.withIRWindow(settings);
    }
  }else if(workspaceB&&bIRSelection&&next==="ir-spectral"){
    const settings=readSpectral(target.irSampleRate??target.sampleRate,bIRSelection),current=target.irSpectral;
    if(!current||Object.entries(settings).some(([key,value])=>
      key==="calibration"?target.irSpectralCalibration!==value:current[key]!==value)){
      message("IRを再合成中…（旧音を維持）");
      target=await target.withIRSpectral(settings,spectralWorker.render);
    }
  }else if(target.progressive&&next==="ir-spectral"&&!target.irSpectral){
    initializeProgressiveSpectralControls(target);
    message("IRを再合成中…（入力音源は逐次読込のまま維持）");
    target=await target.withIRSpectral(readSpectral(target.irSampleRate),spectralWorker.render);
  }
  const oldTimeline=activeTimeline??session.timeline;
  const nextTimeline=outputTimeline(target,next);
  const currentTime=oldTimeline.timeAtFrame(player.state.position);
  const frame=nextTimeline.clampFrame(nextTimeline.frameAtTime(currentTime));
  if((next!==mode||!isScrubMode(next)||!player.setMix(binding.value,$("solo").value))&&
     !await loadMode(target,next,{frame})){
    if(workspaceB&&target!==session)target.dispose?.();
    return;
  }
  if(target!==session){const previous=session;session=target;previous.dispose?.();}
  activeTimeline=nextTimeline;seek.max=String(activeTimeline.length);
  wave.setInterval({interval:activeTimeline});
  if(isScrubMode(next)){showAxes(player.state.axes);showCalibration(player.state.calibration);}
  mode=appliedMode=next;if(next!=="dry")lastWetMode=next;
  pendingWave=null;pendingWetWave=null;wave.refresh(true);
  wetWave.setSignal(isScrubMode(next)?player.state.wetSignal:null);
  if(next==="ir-spectral")showSpectral(session,{reset:!workspaceB&&!!session.progressive});
  if(next==="ir-window")showWindow(session);
  message("適用: "+mode+" / Wet "+(binding.value*100).toFixed(3)+"%");
  show(player.state.position);
}
function preparationJob(revision){
  const sourceType=$("source").value,irType=$("ir").value;
  const frequency=Number($("frequency").value),irLength=Number($("ir-length").value);
  const source=sourceType==="file"?sourceFile:makeSource(sourceType,{frequency});
  const ir=irType==="file"?irFile:makeIR(irType,{seconds:irLength});
  if(!source||!ir)throw Error("素材を選択してください");
  const predelay=readNumber("predelay")/1000,irWindow=readWindow();
  return {revision,source,ir,predelay,irWindow,sourceType,
    sourceKey:sourceType==="file"?"file:"+sourceFileRevision:`${sourceType}:${frequency}`,
    irKey:irType==="file"?"file:"+fileReadRevision.ir:`${irType}:${irLength}`};
}
function requestPreparation(){
  const revision=++preparationRevision;
  status.dataset.prepared="false";
  queuedPreparation=null;cancelWindowRequests();spectralWorker.cancel();
  let job;
  try{job=preparationJob(revision);}
  catch(error){initialPlayRequested=false;controls();message("比較音を更新できません: "+error.message);return;}
  queuedPreparation=job;
  message("比較音を更新中…（適用中の音を維持）");
  // Create/resume the player while the control change still has user activation.
  if(!player)void audio().catch(error=>{if(revision===preparationRevision)message("再生機構を初期化できません: "+error.message);});
  pumpPreparation();
}
function pumpPreparation(){
  if(preparationWork||windowWork||!queuedPreparation)return;
  const job=queuedPreparation;queuedPreparation=null;
  preparationWork=(async()=>{
    try{
      let next;
      if(job.source?.read){
        const estimate=estimatePreparedComparisonBytes({sourceFrames:job.source.sourceFrames,
          sourceSampleRate:job.source.sampleRate,sourceChannels:job.source.channelCount,
          irFrames:job.ir.channels[0].length,irSampleRate:job.ir.sampleRate,irChannels:job.ir.channels.length,
          processingRate:job.ir.sampleRate,delaySeconds:job.predelay});
        if(estimate.withinBudget){
          if(!job.source.file)throw Error("短尺音源を既存デコーダで準備できません");
          const reader=job.source;
          let cached=nativeSourceCache.get(reader);
          if(!cached||cached.sampleRate!==job.ir.sampleRate){
            let pcm=await readLocalAudio(reader.file);pcm=await resamplePCM(pcm,job.ir.sampleRate);
            cached={sampleRate:job.ir.sampleRate,pcm};nativeSourceCache.set(reader,cached);
          }
          const pcm=cached.pcm;
          if(job.revision!==preparationRevision)return;
          job.waveSource=pcm;
          next=await prepareComparison(pcm,job.ir,{predelay:job.predelay,irWindow:job.irWindow});
        }else{
          if(job.source.canReadPCM===false)
            throw Error("この長さの音源は逐次デコードできません。対応codecの音源か短い音源を選んでください");
          job.waveSource=job.source;
          next=createProgressiveSession(job.source,job.ir,{predelay:job.predelay,irWindowSettings:job.irWindow});
        }
      }else{job.waveSource=job.source;next=await prepareComparison(job.source,job.ir,{predelay:job.predelay,irWindow:job.irWindow});}
      if(job.revision!==preparationRevision)return;
      await applyPreparation(job,next);
    }catch(error){if(job.revision===preparationRevision){
      initialPlayRequested=false;controls();
      if(job.sourceKey!==appliedSourceKey)$("source").value=appliedSourceType;
      message("比較音を更新できません: "+error.message);
    }}
  })().finally(()=>{
    preparationWork=null;
    // A rejected candidate/load error is not a pending initial Play forever.
    // A newer queued request retains the intent; otherwise allow retry.
    if(initialPlayRequested&&!session&&!queuedPreparation){initialPlayRequested=false;controls();}
    if(queuedPreparation&&!busy)pumpPreparation();
    else if(!busy)pumpWindow();
  });
}
async function applyPreparation(job,next){
  if(job.revision!==preparationRevision)return;
  if(busy){queuedPreparation=job;return;}
  await run(async()=>{
    if(job.revision!==preparationRevision)return;
    const stopToken=stopRevision,sourceChanged=job.sourceKey!==appliedSourceKey;
    const stoppedSinceRequest=explicitStopIntent;
    const wasRunning=!stoppedSinceRequest&&!!player?.state.running;
    const previousFrame=Math.round(player?.state.position??0);
    const previousTime=!sourceChanged&&!stoppedSinceRequest&&session&&next.sampleRate>0?
      (activeTimeline??session.timeline).timeAtFrame(previousFrame):0;
    await audio();
    if(job.revision!==preparationRevision)return;
    if(next.progressive&&next.processingRate!==ctx.sampleRate)
      next=next.withProcessingRate(ctx.sampleRate);
    const resume=wasRunning&&stopRevision===stopToken;
    let nextMode=mode,fallbackReason="";
    if(!next.availableModes.includes(nextMode)){
      nextMode=job.predelay<0?"dry":"normal";
      fallbackReason=`長尺音源では${mode}が未対応のため${nextMode==="dry"?"Dry":"Normal"}へ切替`;
    }
    if(next.progressive&&nextMode==="ir-spectral"){
      if(!next.irSpectral)initializeProgressiveSpectralControls(next);
      next=await next.withIRSpectral(readSpectral(next.irSampleRate),spectralWorker.render);
    }
    const destinationTimeline=outputTimeline(next,nextMode);
    const frame=sourceChanged||stoppedSinceRequest?0:
      destinationTimeline.clampFrame(destinationTimeline.frameAtTime(previousTime));
    const previousTimeline=activeTimeline??session?.timeline;
    const preserveAxes=!sourceChanged&&!stoppedSinceRequest&&previousTimeline&&
      isScrubMode(appliedMode)&&isScrubMode(nextMode);
    const positions=preserveAxes?Object.fromEntries(["source","wet"].map(name=>{
      const axis=savedAxes[name];
      if(!axis)return [name,{frame}];
      const signedOutput=next.progressive&&next.predelay<0;
      const axisLength=signedOutput?destinationTimeline.length:
        name==="wet"&&next.progressive?next.wetOutputFrames:next.length;
      const mapFrame=value=>Math.min(axisLength,
        Math.max(0,destinationTimeline.frameAtTime(previousTimeline.timeAtFrame(value))));
      const rangeStartFrame=Math.min(axisLength-1,mapFrame(axis.rangeStartFrame));
      const rangeEndFrame=Math.max(rangeStartFrame+1,mapFrame(axis.rangeEndFrame));
      const mapped={...axis,frame:mapFrame(axis.frame),rangeStartFrame,rangeEndFrame};
      return [name,mapped];
    })):undefined;
    if(positions?.source)positions.source.frame=frame;
    let accepted=await loadMode(next,nextMode,{frame,resume,reset:true,positions});
    if(!accepted&&stopRevision!==stopToken)
      accepted=await loadMode(next,nextMode,{frame:0,resume:false,reset:true,positions:{}});
    if(!accepted)return;
    if(stopRevision!==stopToken)await player.stop();
    mode=appliedMode=nextMode;if(nextMode!=="dry")lastWetMode=nextMode;
    wetApplyRequested=false;clearTimeout(wetApplyTimer);wetApplyTimer=null;
    const priorSession=session,priorProgressive=session?.progressive?session.source:null;
    const priorReader=activeSourceReader,waveSourceChanged=sourceChanged||activeWaveSource!==job.waveSource;
    session=next;if(workspaceB)bIRSelection=null;appliedSourceKey=job.sourceKey;appliedSourceType=job.sourceType;savedAxes=positions??{};pendingWave=null;
    if(priorSession&&priorSession!==next)priorSession.dispose?.();
    activeWaveSource=job.waveSource;
    activeSourceReader=job.sourceType==="file"&&typeof job.source?.read==="function"?job.source:null;
    if(queuedWindow?.mode==="ir-spectral")queuedWindow={...queuedWindow,settings:readSpectral()};
    syncComparisonRange(next,{reset:!preserveAxes});show(player.state.position);
    if(waveSourceChanged)wave.setSource(job.waveSource,next);
    wave.setInterval({interval:activeTimeline});
    if(activeIRKey!==job.irKey){activeIRKey=job.irKey;irWave.setIR(job.ir);}
    else irWave.refresh(true);
    activeIRSource=job.ir;
    if(next.progressive&&job.source?.read)nativeSourceCache.delete(job.source);
    if(priorReader&&priorReader!==activeSourceReader){
      nativeSourceCache.delete(priorReader);
      if(priorReader!==sourceFile)priorReader.dispose();
    }
    else if(priorProgressive&&priorProgressive!==next.source&&priorProgressive!==sourceFile)
      priorProgressive.dispose();
    for(const name of ["source","wet"]){
      const axis=positions?.[name];
      $(name+"-speed").value=String(axis?.speed??1);
      $(name+"-repeat").checked=axis?.repeat??false;
      $(name+"-loop-style").value=axis?.loopStyle??"repeat";
      if(axis){
        $(name+"-range-start").value=String(destinationTimeline.timeAtFrame(axis.rangeStartFrame));
        $(name+"-range-end").value=String(destinationTimeline.timeAtFrame(axis.rangeEndFrame));
      }
    }
    showAxes(player.state.axes);showCalibration(player.state.calibration);
    wetWave.setSignal(isScrubMode(nextMode)?player.state.wetSignal:null);
    showWindow(next);
    if(!next.progressive||next.irSpectral)showSpectral(next,{reset:true});
    else initializeProgressiveSpectralControls(next);
    initializeBIRSelection(next);
    message(fallbackReason?`準備済み: ${fallbackReason}。長尺逐次再生 / Dry・Normal・Reverse・IR Window・Wet Buffer・IR Spectral`:
      next.progressive?"準備済み: 長尺逐次再生 / Dry・Normal・Reverse・IR Window・Wet Buffer・IR Spectral":"準備済み: "+mode);status.dataset.prepared="true";
    if(initialPlayRequested){
      initialPlayRequested=false;
      if(stopRevision===stopToken&&!explicitStopIntent)await player.play();
    }
  });
}
$("prepare").onclick=requestPreparation;
$("source").onchange=()=>{
  const selected=$("source").value;
  if(selected==="file"&&!sourceFile){$("source-file").click();return;}
  if(selected!=="file")previousGeneratedSource=selected;
  fileReadRevision.source++;requestPreparation();
};
$("ir").onchange=()=>{fileReadRevision.ir++;requestPreparation();};
$("frequency").onchange=()=>{if($("source").value!=="file")requestPreparation();};
$("ir-length").onchange=()=>{if($("ir").value!=="file")requestPreparation();};
$("predelay").onchange=requestPreparation;
$("source-file").addEventListener("cancel",()=>{
  if(!sourceFile&&$("source").value==="file")$("source").value=previousGeneratedSource;
});
for(const [id,select,set] of [["source-file","source",v=>sourceFile=v],["ir-file","ir",v=>irFile=v]]){
  $(id).onchange=async()=>{
    const revision=++fileReadRevision[select];
    const file=$(id).files?.[0];if(!file)return;
    // Keep AudioContext activation inside the user-selected file gesture.
    if(!player)void audio().catch(()=>{});
    try{
      const data=select==="source"?await openProgressiveMaterial(file):await readLocalAudio(file);
      if(revision!==fileReadRevision[select])return;
      set(data);
      if(select==="source")sourceFileRevision++;
      const opt=$(select).querySelector('[value="file"]');opt.textContent=workspaceB?file.name:select==="source"?"読み込み済み音声":"読み込み済みIR";
      opt.disabled=false;$(select).value="file";
      requestPreparation();
    }catch(error){if(revision===fileReadRevision[select]){
      if(select==="source"&&!sourceFile&&$("source").value==="file")$("source").value=previousGeneratedSource;
      message(file.name+" を読み込めません: "+error.message);
    }}
    finally{if(revision===fileReadRevision[select])$(id).value="";}
  };
}
for(const button of document.querySelectorAll("[data-mode]"))button.onclick=()=>run(()=>choose(button.dataset.mode));
$("master-volume").oninput=()=>{
  const value=Number($("master-volume").value);
  $("master-volume-value").textContent=value.toFixed(1).replace(/\.0$/,"")+"%";
  player?.setVolume(value/100);
};
$("solo").onchange=()=>{if(!applyLiveMix())void run(()=>choose(mode));};
$("normal-calibration").onchange=()=>{
  if(mode==="normal")void run(()=>choose(mode));
  else $("normal-calibration-applied").textContent="Normal選択時に同一音源を計測";
};
$("play").onclick=()=>{
  explicitStopIntent=false;
  if(workspaceB&&!session){
    initialPlayRequested=true;controls();
    if(!preparationWork&&!queuedPreparation)requestPreparation();
    return;
  }
  void run(async()=>{
    const intent=stopRevision;
    await audio();if(intent!==stopRevision)return;
    if(!isScrubMode(mode)&&player.state.position>=(activeTimeline??session.timeline).length)await player.seek(0);
    if(intent!==stopRevision)return;
    if(!await player.play())return;
    if(intent!==stopRevision){await player.stop();return;}
    message("再生要求を受理");
  });
};
$("pause").onclick=()=>{
  void run(async()=>{await player.pause();message("一時停止");});
};
$("stop").onclick=()=>{
  initialPlayRequested=false;
  if(!player){controls();return;}
  explicitStopIntent=true;stopping=true;controls();
  const request=++stopRevision;
  void player.stop().then(()=>{
    if(request!==stopRevision)return;
    show(0);message("先頭");
  }).catch(error=>{if(request===stopRevision)message("停止できません: "+error.message);})
    .finally(()=>{if(request===stopRevision){stopping=false;controls();}});
};
seek.addEventListener("input",()=>{seeking=true;show(Number(seek.value));});
seek.addEventListener("change",()=>{const frame=Number(seek.value);seeking=false;void run(()=>player.seek(frame));});
for(const name of ["source","wet"]){
  const slider=$(name+"-seek"),speed=$(name+"-speed"),repeat=$(name+"-repeat");
  slider.oninput=()=>{dragging.add(name);$(name+"-position").textContent=(((activeTimeline?.start??session.interval.start)+Number(slider.value))/session.sampleRate).toFixed(3)+" s（要求）";};
  slider.onchange=()=>{const frame=Number(slider.value);dragging.delete(name);void run(async()=>{await player.configureAxis(name,{frame});showAxes(player.state.axes);});};
  speed.onchange=()=>run(async()=>{if(!speed.value.trim())throw Error("速度を入力してください");await player.configureAxis(name,{speed:Number(speed.value)});showAxes(player.state.axes);});
  const applyRange=()=>run(async()=>{
    const toFrame=id=>secondsToFrames(readNumber(id),session.sampleRate)-(activeTimeline?.start??session.interval.start);
    await player.configureAxis(name,{repeat:repeat.checked,loopStyle:$(name+"-loop-style").value,
      rangeStartFrame:toFrame(name+"-range-start"),rangeEndFrame:toFrame(name+"-range-end")});
    showAxes(player.state.axes);message(name+" の反復区間を適用");
  });
  // Disabling repeat must not depend on the validity of the edited draft.
  repeat.onchange=()=>repeat.checked?applyRange():run(async()=>{
    await player.configureAxis(name,{repeat:false});
    showAxes(player.state.axes);message(name+" の反復を解除");
  });
  $(name+"-range-start").onchange=applyRange;$(name+"-range-end").onchange=applyRange;
  $(name+"-loop-style").onchange=applyRange;
}
$("wet-calibration").onchange=()=>run(async()=>{
  if(!player.setCalibration($("wet-calibration").value))throw Error("Wet独立参照方式を選択してください");
  showCalibration(player.state.calibration);
});
function requestIRWindowEdit(id){
  if(workspaceB&&id!=="ir-calibration"){
    try{reconcileBWindowSelection(id);}
    catch(error){message("IRを更新できません: "+error.message);return;}
  }
  requestWindow();
}
$("ir-window-scrub").oninput=()=>{$("ir-window-start").value=$("ir-window-scrub").value;requestIRWindowEdit("ir-window-start");};
for(const id of ["ir-window-start","ir-window-length","ir-calibration"])$(id).onchange=()=>requestIRWindowEdit(id);
for(const [id,speed] of [["ir-speed-reverse",-1],["ir-speed-hold",0],["ir-speed-forward",1]]){
  $(id).onclick=()=>{
    const draft=Number(irSpeedField.value);
    const validDraft=irSpeedField.value.trim()!==""&&Number.isFinite(draft)&&
      draft>=Number(irSpeedField.min)&&draft<=Number(irSpeedField.max);
    const currentSpeed=validDraft?draft:session?.irSpectral?.speed;
    const requested=workspaceB?(speed===0?(appliedMode==="ir-spectral"&&currentSpeed===0?lastIRNonzeroSpeed:0):speed*Math.abs(lastIRNonzeroSpeed)):speed;
    if(appliedMode==="ir-spectral"){$("ir-spectral-speed").value=String(requested);requestWindow("ir-spectral");showOperationControls();return;}
    void run(async()=>{
      await choose("ir-spectral");
      if(appliedMode!=="ir-spectral")return;
      $("ir-spectral-speed").value=String(requested);requestWindow("ir-spectral");
    });
  };
}
function requestSpectralEdit(id){
  if(workspaceB&&["ir-spectral-start","ir-spectral-range-start","ir-spectral-range-end","ir-spectral-boundary"].includes(id)){
    try{reconcileBIRSelection(id);}
    catch(error){message("IRを更新できません: "+error.message);return;}
  }
  requestWindow("ir-spectral");
}
$("ir-spectral-scrub").oninput=()=>{$("ir-spectral-start").value=$("ir-spectral-scrub").value;requestSpectralEdit("ir-spectral-start");};
for(const id of spectralFields.filter(id=>id!=="ir-spectral-scrub"))$(id).onchange=()=>{
  if(id==="ir-spectral-start")$("ir-spectral-scrub").value=$(id).value;
  requestSpectralEdit(id);
};
if(workspaceB){
  // Same IR coordinate/selection contract as the existing wave adapter.
  const applySpeed=value=>{
    if(!Number.isFinite(value)||value<Number(irSpeedField.min)||value>Number(irSpeedField.max)||appliedMode!=="ir-spectral")return false;
    irSpeedField.value=String(value);requestWindow("ir-spectral");return true;
  };
  $("ir-speed-rail").oninput=()=>applySpeed(Number($("ir-speed-rail").value));
  const wheel=createDigitWheelPicker({onValue:(_key,value)=>applySpeed(value)});
  $("ir-speed-wheel").onclick=()=>wheel.open({key:"ir-speed",label:"IR参照速度 (×)",value:readNumber("ir-spectral-speed"),places:[0,-1,-2,-3],signed:true,trigger:$("ir-speed-wheel")});
  $("ir-range-move").oninput=()=>{
    if(!session||!["ir-window","ir-spectral"].includes(appliedMode))return;
    if(!bIRSelection)return;
    editBIRRange({delta:Number($("ir-range-move").value)-bIRSelection.start});
  };
  const wetMove=$("wet-range-move");
  wetMove.oninput=()=>{wetMoveDraft=Number(wetMove.value);};
  wetMove.addEventListener("pointercancel",()=>{wetMoveDraft=null;refreshBTimeControls();});
  wetMove.onchange=()=>{
    const requested=wetMoveDraft??Number(wetMove.value);
    wetMoveDraft=null;
    const axis=player?.state.axes?.wet,frames=wetAxisFrames();
    if(!axis||!isScrubMode(appliedMode)||!frames||!Number.isFinite(requested))return;
    const selection=spectralSelection({frames,start:axis.rangeStartFrame,end:axis.rangeEndFrame,reference:axis.frame,looping:axis.repeat});
    const next=editSpectralSelection(selection,{delta:requested-selection.start});
    if(next.start===selection.start){refreshBTimeControls();return;}
    void run(async()=>{
      const receipt=await player.configureAxis("wet",{rangeStartFrame:next.start,rangeEndFrame:next.end,frame:next.reference});
      if(receipt?.stale)throw Error("Wet範囲の更新が取り消されました");
      const current=player.state.axes.wet;
      if(current.rangeStartFrame!==next.start||current.rangeEndFrame!==next.end)
        throw Error("Wet範囲が適用されませんでした");
      const seconds=frame=>((activeTimeline?.start??session.interval.start)+frame)/session.sampleRate;
      $("wet-range-start").value=String(seconds(current.rangeStartFrame));$("wet-range-end").value=String(seconds(current.rangeEndFrame));
      showAxes(player.state.axes);wetWave.refresh(true);message("Wet の反復区間を移動");
    });
  };
  wetMove.addEventListener("blur",()=>{wetMoveDraft=null;refreshBTimeControls();});
}
window.addEventListener("pagehide",()=>{cancelWindowRequests();spectralWorker.dispose();wave.dispose();irWave.dispose();wetWave.dispose();outputSpectrum.dispose();materialSpectrum?.dispose();materialSpectrogram?.dispose();player?.dispose();void ctx?.close();},{once:true});
controls();
