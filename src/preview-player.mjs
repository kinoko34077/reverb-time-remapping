import {createSourcePCMBridge} from "../shared/atf/source-pcm-bridge.mjs";
import {createScrubPair} from "./scrub-pair.mjs";
import {createLiveConvolutionGraph} from "./live-convolution.mjs";
import {matchKernelSampleRate,renderConvolutionHistory} from "./progressive-convolution.mjs";
import {axisPlan,axisSource,displayAxisFrame} from "./scrub-pair.mjs";
import {createPreviewOutputProtection} from "./output-protection.mjs";
import {releaseScrubSpeed,returnToPlaySpeed,scaleScrubInertia,scrubReturnDuration} from "../shared/atf/scrub-kinetics.mjs";

// Optional experiment calibration is applied on its route; the common
// output stage protects the final mixed audition.
export function createPreviewPlayer(ctx,{onState=()=>{},createBridge=createSourcePCMBridge,
  restoreHistory=renderConvolutionHistory,createAnalyser=()=>ctx.createAnalyser(),outputDestination=ctx.destination}={}){
  let current=null,route=null,currentGraph=null,currentSignal=null,currentGain=1,currentHistory=null;
  let position=0,running=false,revision=0,disposed=false;
  // Only a newly prepared, never-started graph may skip history reconstruction.
  let preparedForPlay=false;
  // Only B's current-input convolution routes opt in. Raw +1 is the default.
  let liveSourceConfig=null,liveSourceMapping=null,liveSourceInput=null;
  const mappedFrame=(mapping,frame)=>mapping?.reader?.toSourceFrame?mapping.reader.toSourceFrame(frame):frame;
  function liveSourcePlan(signal,frame,config={},temporary=false){
    const settings={speed:1,repeat:false,rangeStartFrame:0,rangeEndFrame:signal.sourceFrames,loopStyle:"repeat",returning:false,...config,frame};
    const mode=!temporary&&settings.speed===1?"raw":"pv";
    return {settings,mode,mapping:{...axisSource(signal,settings,mode),mode,temporary}};
  }
  function liveSourceState(){
    if(!liveSourceConfig)return null;
    const {speed,repeat,rangeStartFrame,rangeEndFrame,loopStyle}=liveSourceConfig;
    const virtual=current?.latest?.sourceFrame;
    return {frame:position,speed,repeat,rangeStartFrame,rangeEndFrame,loopStyle,
      returning:liveSourceMapping?.reader?.isReturning?(virtual===undefined?!!liveSourceConfig.returning:liveSourceMapping.reader.isReturning(virtual)):false,gestureSpeed:liveSourceMapping?.temporary?liveSourceMapping.plan.speed:null};
  }
  function liveSourceResumeConfig(){
    return liveSourceConfig?{...liveSourceConfig,returning:liveSourceState().returning}:null;
  }
  function disconnectLiveInput(){liveSourceInput?.disconnect();liveSourceInput=null;}
  let excitationEnabled=true,historyDiverged=false,historyReset=false;
  const waveGestures=new Map();
  const armedWaveGestures=new Set();
  const retiring=new Set();
  const candidateWaits=new Set();
  const gain=ctx.createGain();gain.gain.value=1;
  const protection=createPreviewOutputProtection(ctx),ceiling=protection.output;
  const volume=ctx.createGain();volume.gain.value=1;
  const analysisMute=ctx.createGain();analysisMute.gain.value=0;
  function stereoTap(inputs){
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
  gain.connect(volume);volume.connect(protection.input);
  // Keep the stereo output route intact; the silent tap branch measures L/R separately.
  ceiling.connect(outputDestination);
  const outputTap=stereoTap([ceiling]),outputAnalysers=outputTap.analysers;
  analysisMute.connect(ctx.destination);
  let branchObservation=null;
  function releaseBranchObservation(){
    if(branchObservation){branchObservation.dry.dispose();branchObservation.wet.dispose();branchObservation=null;}
  }
  function branchNodes(){return currentGraph?.branches??current?.getBranchNodes?.()??null;}
  function getBranchAnalysers(){
    const nodes=branchNodes();
    if(disposed||!running||!nodes||retiring.size){releaseBranchObservation();return null;}
    const history=currentHistory?.gainNode??null;
    if(!branchObservation||branchObservation.bridge!==current||branchObservation.history!==history){
      releaseBranchObservation();
      const dry=stereoTap([nodes.dry]);let wet;
      try{wet=stereoTap(history?[nodes.wet,history]:[nodes.wet]);}
      catch(error){dry.dispose();throw error;}
      branchObservation={bridge:current,history,dry,wet,readyAt:ctx.currentTime+dry.analysers[0].fftSize/ctx.sampleRate};
    }
    if(ctx.currentTime<branchObservation.readyAt)return null;
    return {dry:branchObservation.dry.analysers,wet:branchObservation.wet.analysers};
  }
  let displayProgress=null;
  const report=(extra={})=>{displayProgress=extra.event?.type==="progress"?extra.event:null;onState({position,running,wetSignal:current?.wetSignal,...extra});};
  function ensure(){if(disposed)throw Error("再生機構は終了済みです");}
  function gestureFor(name){
    let gesture=waveGestures.get(name);
    if(!gesture){gesture={name,frame:0,speed:null,token:0,raf:0,inFlight:null,loop:null};waveGestures.set(name,gesture);}
    return gesture;
  }
  function beginWaveGesture(name){
    ensure();if(!["source","wet"].includes(name))throw new RangeError("波形スクラブ軸が不正です");
    const gesture=gestureFor(name);gesture.wasRunning=running;
    ++gesture.token;if(gesture.raf)cancelAnimationFrame(gesture.raf);gesture.raf=0;
    armedWaveGestures.add(name);
  }
  function requestedSpeed(name){return (name==="source"?liveSourceConfig?.speed:undefined)??current?.axes?.[name]?.speed??1;}
  function gestureLength(name){
    if(name==="source")return currentSignal?.sourceFrames??currentSignal?.channels?.[0]?.length??0;
    if(name==="wet"){
      const signal=current?.wetSignal;
      return signal?.sourceFrames??signal?.channels?.[0]?.length??current?.axes?.wet?.rangeEndFrame??0;
    }
    return 0;
  }
  async function applyWaveGesture(name,frame,speed,gesture){
    const target=current;
    if(!target||!currentSignal)throw Error("比較音が準備されていません");
    const length=gestureLength(name);
    if(!Number.isSafeInteger(frame)||length<1)
      throw new RangeError("波形スクラブ位置が範囲外です");
    frame=Math.max(0,Math.min(length-1,frame));
    gesture.frame=frame;gesture.speed=speed;
    if(name==="source"&&liveSourceConfig)return configureLiveSource({frame,speed},{temporary:true});
    if(typeof target.scrubAxis==="function"){
      const receipt=await target.scrubAxis(name,frame,speed);
      if(target===current&&!receipt?.stale){position=target.axes?.source?.frame??position;report({phase:"wave-scrub",axis:name});}
      return receipt;
    }
    if(name!=="source"||typeof target.scrub!=="function"||
       typeof target.setLoopConfiguration!=="function")
      throw Error("この再生方式では波形スクラブを利用できません");
    const plan=axisPlan({frame,speed,rangeStartFrame:0,rangeEndFrame:length},
      length,currentSignal.sampleRate,"raw");
    if(!gesture.loop||gesture.loop.a!==plan.a||gesture.loop.b!==plan.b||gesture.loop.enabled!==plan.loop){
      await target.setLoopConfiguration(plan.a,plan.b,plan.loop);
      gesture.loop={a:plan.a,b:plan.b,enabled:plan.loop};
    }
    const receipt=await target.scrub(plan.frame,plan.speed);
    if(target===current&&!receipt?.stale){
      position=plan.frozen?plan.anchor:(receipt?.sourceFrame??plan.frame);
      report({phase:"wave-scrub",axis:name});
    }
    return receipt;
  }
  async function applyWaveGestureSpeed(name,speed,gesture){
    const target=current;
    if(!target||!currentSignal)throw Error("比較音が準備されていません");
    let receipt;
    if(name==="source"&&liveSourceConfig){gesture.speed=speed;return configureLiveSource({speed},{temporary:true});}
    if(typeof target.setScrubAxisSpeed==="function"){
      receipt=await target.setScrubAxisSpeed(name,speed);
      if(target===current&&!receipt?.stale){
        position=target.axes?.source?.frame??position;report({phase:"wave-scrub",axis:name});
      }
      gesture.speed=speed;return receipt;
    }
    if(name!=="source"||typeof target.setSpeed!=="function"||
       typeof target.setLoopConfiguration!=="function")
      throw Error("この再生方式では波形速度の連続復帰を利用できません");
    const length=gestureLength(name);
    if(length<1)throw new RangeError("波形スクラブ範囲がありません");
    const frame=Math.max(0,Math.min(length-1,Math.round(gesture.frame)));
    const plan=axisPlan({frame,speed,rangeStartFrame:0,rangeEndFrame:length},
      length,currentSignal.sampleRate,"raw");
    if(!gesture.loop||gesture.loop.a!==plan.a||gesture.loop.b!==plan.b||gesture.loop.enabled!==plan.loop){
      await target.setLoopConfiguration(plan.a,plan.b,plan.loop);
      gesture.loop={a:plan.a,b:plan.b,enabled:plan.loop};
    }
    receipt=await target.setSpeed(plan.speed);
    if(target===current&&!receipt?.stale){
      position=receipt?.sourceFrame??target.latest?.sourceFrame??position;
      gesture.frame=position;report({phase:"wave-scrub",axis:name});
    }
    gesture.speed=speed;return receipt;
  }
  async function restoreWaveGesture(name,gesture){
    if(gesture.speed===null)return;
    const target=current;if(!target)return;
    if(name==="source"&&liveSourceConfig){
      if(liveSourceMapping?.temporary)await configureLiveSource({frame:Math.round(position)});
    }else if(typeof target.endScrubAxis==="function"){
      await target.endScrubAxis(name);
    }else if(name==="source"&&typeof target.scrub==="function"){
      const length=gestureLength(name),speed=requestedSpeed(name);
      if(length>0){
        const frame=Math.min(length-1,Math.max(0,Math.round(gesture.frame)));
        const plan=axisPlan({frame,speed,rangeStartFrame:0,rangeEndFrame:length},
          length,currentSignal.sampleRate,"raw");
        await target.setLoopConfiguration(plan.a,plan.b,plan.loop);
        gesture.loop={a:plan.a,b:plan.b,enabled:plan.loop};
        const receipt=await target.scrub(plan.frame,plan.speed);
        if(target===current&&!receipt?.stale){position=receipt?.sourceFrame??plan.frame;report({phase:"wave-scrub-restored",axis:name});}
      }
    }
    gesture.speed=null;
  }
  async function cancelWaveGesture(name){
    armedWaveGestures.delete(name);
    const gesture=waveGestures.get(name);if(!gesture)return;
    ++gesture.token;if(gesture.raf)cancelAnimationFrame(gesture.raf);gesture.raf=0;
    if(gesture.inFlight)try{await gesture.inFlight;}catch{}
    try{await restoreWaveGesture(name,gesture);}finally{waveGestures.delete(name);}
  }
  async function cancelWaveGestures(){
    armedWaveGestures.clear();
    await Promise.all([...waveGestures.keys()].map(cancelWaveGesture));
  }
  async function waveScrub(name,frame,speed,phase){
    ensure();
    if(!["source","wet"].includes(name)||
       !["move","hold","release","cancel"].includes(phase))
      throw new RangeError("波形スクラブ操作が不正です");
    if((phase==="move"||phase==="hold"||phase==="release")&&!armedWaveGestures.has(name))return;
    if(phase==="release")armedWaveGestures.delete(name);
    if(phase==="cancel")armedWaveGestures.delete(name);
    if((phase==="cancel"||phase==="release")&&!waveGestures.has(name))return;
    const gesture=gestureFor(name);
    if(Number.isSafeInteger(frame))gesture.frame=frame;
    if(gesture.raf){cancelAnimationFrame(gesture.raf);gesture.raf=0;}
    const token=++gesture.token;
    if(phase==="move"||phase==="hold"){
      const work=applyWaveGesture(name,gesture.frame,phase==="hold"?0:speed,gesture);
      gesture.inFlight=work;
      try{return await work;}finally{if(gesture.inFlight===work)gesture.inFlight=null;}
    }
    if(phase==="cancel"){
      const wasRunning=gesture.wasRunning,target=current;
      await cancelWaveGesture(name);
      if(!wasRunning&&running&&target&&target===current){
        const receipt=await target.pause();
        if(target===current&&!disposed){position=receipt?.sourceFrame??position;running=false;report({phase:"accepted"});}
      }
      return;
    }
    const from=scaleScrubInertia(releaseScrubSpeed(speed,0));
    const requested=requestedSpeed(name),duration=scrubReturnDuration(from,1),started=performance.now();
    const tick=async()=>{
      if(token!==gesture.token)return;
      const elapsed=performance.now()-started;
      const next=returnToPlaySpeed(from,requested,elapsed,duration);
      const work=applyWaveGestureSpeed(name,next,gesture);gesture.inFlight=work;
      try{await work;}catch(error){if(token===gesture.token){report({error:error.message});await cancelWaveGesture(name);}return;}
      finally{if(gesture.inFlight===work)gesture.inFlight=null;}
      if(token!==gesture.token)return;
      if(elapsed<duration)gesture.raf=requestAnimationFrame(()=>{gesture.raf=0;void tick();});
      else {
        try{const work=restoreWaveGesture(name,gesture);gesture.inFlight=work;await work;}
        catch(error){report({error:error.message});}
        finally{if(token===gesture.token)waveGestures.delete(name);}
      }
    };
    gesture.raf=requestAnimationFrame(()=>{gesture.raf=0;void tick();});
  }
  function stopHistory(history){
    if(!history?.buffer)return;
    if(history.started)history.offset=Math.min(history.buffer.duration,
      history.offset+Math.max(0,ctx.currentTime-history.startedAt));
    history.started=false;
    try{history.node?.stop();}catch{}
    history.node?.disconnect();history.gainNode?.disconnect();history.node=null;history.gainNode=null;
  }
  function startHistory(history,destination,outputTime=ctx.currentTime){
    if(!history?.buffer||history.node||history.offset>=history.buffer.duration)return;
    const elapsed=history.started?Math.max(0,ctx.currentTime-history.startedAt):
      Math.max(0,ctx.currentTime-outputTime);
    history.offset=Math.min(history.buffer.duration,history.offset+elapsed);
    history.started=true;history.startedAt=ctx.currentTime;
    if(history.offset>=history.buffer.duration)return;
    const node=ctx.createBufferSource(),gainNode=ctx.createGain();
    node.buffer=history.buffer;gainNode.gain.value=history.wetGain;
    node.connect(gainNode);gainNode.connect(destination);
    history.node=node;history.gainNode=gainNode;
    node.onended=()=>{if(history.node===node){history.offset=history.buffer.duration;history.started=false;history.node=null;history.gainNode=null;}};
    node.start(ctx.currentTime,history.offset);
  }
  function release(bridge,node,graph,history){
    stopHistory(history);bridge?.dispose();graph?.dispose();node?.disconnect();
  }
  // A new load, Stop or disposal invalidates only pending candidate waits.
  // Old bridges remain audible until the accepted handoff.
  function invalidateCandidates(){
    displayProgress=null;
    const token=++revision;
    for(const cancel of [...candidateWaits])cancel();
    return token;
  }
  const wetAmount=(mix,solo)=>solo==="dry"?0:solo==="wet"?1:mix;
  async function load(signal,appliedGain,{frame=position,resume=running,reset=false,preserveFrame=false,scrub=null,positions={},crossfade=false,preserveWaveGestures=false,sourceConfig=null}={}){
    ensure();if(!preserveWaveGestures)await cancelWaveGestures();const token=invalidateCandidates();
    const reader=signal?.source&&typeof signal.source.read==="function"?signal.source:null;
    const length=reader?signal.sourceFrames:signal.channels[0].length;
    const initial=Math.min(length,Math.max(0,Math.round(frame)));
    const live=signal.sourceTime&&reader&&!scrub?liveSourcePlan(signal,initial,sourceConfig??{}):null;
    let next,nextRoute,nextGraph=null,nextKernel=null,nextHistory=null,readyEvent=null;
    let candidateError=null,renderWait=null;
    const stale=()=>disposed||token!==revision;
    const abandon=()=>{release(next,nextRoute,nextGraph,nextHistory);return false;};
    // The command ID is only meaningful within this candidate's own bridge.
    // The old route's receipts never reach this closure.
    function waitForCandidateRender(requestId){
      if(stale())return Promise.resolve(null);
      if(!Number.isSafeInteger(requestId))return Promise.reject(Error("候補の再生要求IDが不正です"));
      if(candidateError)return Promise.reject(candidateError);
      if(readyEvent?.requestId===requestId)return Promise.resolve(readyEvent);
      return new Promise((resolve,reject)=>{
        let timer;
        const finish=(event,error)=>{
          clearTimeout(timer);candidateWaits.delete(cancel);renderWait=null;
          if(error)reject(error);else resolve(event);
        };
        const cancel=()=>finish(null);
        renderWait={requestId,resolve:event=>finish(event),reject:error=>finish(null,error)};
        candidateWaits.add(cancel);
        timer=setTimeout(()=>finish(null,Error("候補の音声出力の準備が確認できません")),2500);
      });
    }
    try{
      const onEvent=event=>{
        if(disposed)return;
        if(!stale()&&event.type==="render-applied"&&event.running&&event.missingFramesInBlock===0){
          readyEvent=event;
          if(renderWait?.requestId===event.requestId)renderWait.resolve(event);
        }
        if(!stale()&&current!==next&&event.type==="fatal-error"){
          candidateError=Error(event.message);renderWait?.reject(candidateError);
        }
        if(!stale()&&event.type==="render-superseded"&&renderWait?.requestId===event.requestId)
          renderWait.reject(Error("候補の再生要求が別の要求に置換されました"));
        if(current!==next)return;
        if(event.type==="progress"||event.type==="render-applied"||event.type==="axis-accepted"||event.type==="pair-accepted"){
          position=mappedFrame(live?.mapping,event.sourceFrame);running=event.running&&!event.ended;
          if(event.running)preparedForPlay=false;
          report({event,axes:event.axes,calibration:event.calibration});
        }else if(event.type==="fatal-error"){preparedForPlay=false;if(!event.axis)running=false;report({error:event.message,event});}
      };
      next=scrub?await createScrubPair({ctx,dry:signal,wet:scrub.wet,mode:scrub.mode,mix:scrub.mix,solo:scrub.solo,calibration:scrub.calibration,sourceProcessingMode:scrub.sourceProcessingMode,onEvent,
        positions:{source:{frame:initial,...positions.source},wet:{frame:initial,...positions.wet}}}):
        await createBridge(live?{ctx,source:live.mapping.reader,sourceSampleRate:signal.sampleRate,
          startFrame:live.mapping.frame,speed:live.mapping.plan.speed,loopStartFrame:live.mapping.a,
          loopEndFrame:live.mapping.b,loopEnabled:live.mapping.loop,processingMode:live.mode,onEvent}:
          {ctx,source:reader,sourceChannels:signal.channels,sourceSampleRate:signal.sampleRate,
          sourceFrames:reader?signal.sourceFrames:undefined,startFrame:initial,processingMode:"raw",onEvent});
      if(stale())return abandon();
      nextRoute=ctx.createGain();nextRoute.gain.value=0;
      if(reader&&["normal","ir-window"].includes(signal.mode)){
        const ir=await matchKernelSampleRate(ctx,signal.ir);
        if(stale())return abandon();
        if(signal.predelay<0)throw Error("長尺Normalの負Predelayには先読み経路が必要です");
        nextGraph=createLiveConvolutionGraph(ctx,{sourceChannels:reader.channelCount,ir,
          wet:signal.mix,solo:signal.solo,predelaySeconds:signal.predelay,
          wetScale:signal.wetCalibrationScale??1});
        nextKernel=ir;
        nextGraph.setExcitation(excitationEnabled,{immediate:true});
        next.connect(nextGraph.input);nextGraph.output.connect(nextRoute);
      }else next.connect(nextRoute);
      const prepareHistory=async frame=>{
        // A gate-altered input history is not the original source passage.
        // Until actual history storage is available, do not fabricate it.
        if(!reader||!nextGraph||historyDiverged)return null;
        const history=await restoreHistory(ctx,reader,nextKernel,frame,
          {predelaySeconds:signal.predelay});
        if(!history)return null;
        const buffer=ctx.createBuffer(history.channels.length,history.channels[0].length,history.sampleRate);
        history.channels.forEach((channel,index)=>buffer.copyToChannel(channel,index));
        return {buffer,offset:0,startedAt:0,started:false,
          wetGain:wetAmount(signal.mix,signal.solo)*(signal.wetCalibrationScale??1),node:null,gainNode:null};
      };
      nextRoute.connect(gain);
      if(crossfade&&resume&&running&&!scrub&&!live&&!liveSourceConfig&&current?.processingMode==="raw"){
        // Align to the last render-thread clock sample, not a UI slider.
        // Separate Worklets do not provide sample-exact scheduled starts.
        const last=current.latest;
        const estimated=last?.running&&!last.ended&&Number.isFinite(last.outputTime)?
          last.sourceFrame+Math.max(0,ctx.currentTime-last.outputTime)*signal.sampleRate:position;
        let target=Math.min(length,Math.max(0,Math.round(estimated)));
        if(target<length){
          await next.seek(target);
          if(stale())return abandon();
          const live=current.latest;
          const alignedStart=live?.running&&!live.ended&&Number.isFinite(live.outputTime)?
            Math.min(length,Math.max(0,Math.round(live.sourceFrame+
              Math.max(0,ctx.currentTime-live.outputTime)*signal.sampleRate))):target;
          if(alignedStart!==target)await next.seek(alignedStart);
          if(stale())return abandon();
          readyEvent=null;
          const playReceipt=await next.play();
          if(stale())return abandon();
          readyEvent=await waitForCandidateRender(playReceipt?.requestId);
          if(stale())return abandon();
          nextHistory=await prepareHistory(alignedStart);
          if(stale())return abandon();
          if(nextHistory){
            const liveNext=next.latest;
            const liveNextFrame=liveNext?.running&&!liveNext.ended&&Number.isFinite(liveNext.outputTime)?
              liveNext.sourceFrame+Math.max(0,ctx.currentTime-liveNext.outputTime)*signal.sampleRate:
              liveNext?.sourceFrame??alignedStart;
            const advancedFrames=Math.max(0,liveNextFrame-alignedStart);
            nextHistory.offset=Math.min(nextHistory.buffer.duration,
              advancedFrames/signal.sampleRate);
          }
          startHistory(nextHistory,nextRoute,ctx.currentTime);
          const previous={bridge:current,node:route,graph:currentGraph,history:currentHistory};
          retiring.add(previous);
          const now=ctx.currentTime,end=now+.025;
          route.gain.cancelScheduledValues(now);route.gain.setValueAtTime(route.gain.value,now);
          route.gain.linearRampToValueAtTime(0,end);
          nextRoute.gain.setValueAtTime(0,now);nextRoute.gain.linearRampToValueAtTime(appliedGain,end);
          releaseBranchObservation();current=next;route=nextRoute;currentGraph=nextGraph;currentHistory=nextHistory;
          const handoff=next.latest;
          position=handoff?.running&&!handoff.ended&&Number.isFinite(handoff.outputTime)?
            handoff.sourceFrame+Math.max(0,ctx.currentTime-handoff.outputTime)*signal.sampleRate:
            readyEvent.sourceFrame;
          currentSignal=signal;currentGain=appliedGain;running=true;preparedForPlay=false;
          historyReset=!!nextGraph&&historyDiverged&&alignedStart>0;
          report({phase:"crossfade",event:readyEvent});
          await new Promise(resolve=>setTimeout(resolve,40));
          release(previous.bridge,previous.node,previous.graph,previous.history);retiring.delete(previous);
          report({phase:"ready"});return true;
        }
      }
      const paused=current?await current.pause():null;
      if(stale())return abandon();
      const target=reset||preserveFrame?initial:resume?Math.min(length,Math.max(0,Math.round(paused?.sourceFrame??position))):initial;
      if(target!==initial&&!live){
        if(scrub){
          await next.configure("source",{frame:target});
          if(!positions.wet)await next.configure("wet",{frame:target});
        }else await next.seek(target);
      }
      if(stale())return abandon();
      const appliedFrame=live?mappedFrame(live.mapping,live.mapping.frame):target;
      nextHistory=await prepareHistory(appliedFrame);
      if(stale())return abandon();
      releaseBranchObservation();disconnectLiveInput();release(current,route,currentGraph,currentHistory);current=next;route=nextRoute;
      currentGraph=nextGraph;currentHistory=nextHistory;currentSignal=signal;currentGain=appliedGain;
      liveSourceConfig=live?.settings??null;liveSourceMapping=live?.mapping??null;
      historyReset=!!nextGraph&&historyDiverged&&appliedFrame>0;
      position=appliedFrame;running=false;route.gain.value=appliedGain;
      preparedForPlay=!!nextGraph&&!resume&&appliedFrame<length;
      if(resume&&(scrub||appliedFrame<length)){
        const active=current;
        await active.play();
        if(stale()){
          try{await active.pause();}catch{}
          if(current===active)running=false;
          // Stop may invalidate playback after this bridge was installed.
          // Keep the caller's mode state aligned with the bridge that remains current.
          return !disposed&&current===active;
        }
        running=true;
        if(currentHistory)startHistory(currentHistory,route,ctx.currentTime);
      }
      report({phase:"ready"});return true;
    }catch(error){if(next!==current)release(next,nextRoute,nextGraph,nextHistory);throw error;}
  }
  async function play(){
    ensure();if(!current)return false;
    if(!running&&!preparedForPlay&&currentSignal?.source&&["normal","ir-window"].includes(currentSignal.mode))
      return load(currentSignal,currentGain,{frame:position,resume:true,reset:true,
        preserveWaveGestures:armedWaveGestures.size>0,sourceConfig:liveSourceResumeConfig()});
    const token=revision,target=current;
    preparedForPlay=false;
    await target.play();
    if(disposed||current!==target||token!==revision){try{await target.pause();}catch{}return false;}
    running=true;
    if(currentHistory)startHistory(currentHistory,route,ctx.currentTime);
    report({phase:"accepted"});return true;
  }
  async function pause(){
    await cancelWaveGestures();
    ensure();if(!current)return;
    const token=revision,target=current;
    preparedForPlay=false;
    const rebuildOnResume=currentSignal?.source&&["normal","ir-window"].includes(currentSignal.mode);
    stopHistory(currentHistory);
    if(rebuildOnResume)route?.gain.setTargetAtTime(0,ctx.currentTime,.003);
    const receipt=await target.pause();
    if(disposed||current!==target||token!==revision)return;
    position=mappedFrame(liveSourceMapping,receipt.sourceFrame);running=false;releaseBranchObservation();report({phase:"accepted"});
  }
  async function stop(){
    await cancelWaveGestures();releaseBranchObservation();
    ensure();const token=invalidateCandidates(),target=current;
    preparedForPlay=false;
    if(!target){position=0;running=false;report({phase:"stopped"});return;}
    if(currentSignal?.source&&["normal","ir-window"].includes(currentSignal.mode)){
      stopHistory(currentHistory);
      const now=ctx.currentTime;
      route?.gain.cancelScheduledValues(now);
      route?.gain.setTargetAtTime(0,now,.003);
      const receipt=await target.pause();
      if(disposed||current!==target||token!==revision)return;
      position=mappedFrame(liveSourceMapping,receipt.sourceFrame);running=false;
      const config=liveSourceResumeConfig();
      historyDiverged=!excitationEnabled||!!config&&(config.speed!==1||config.repeat);historyReset=false;
      await load(currentSignal,currentGain,{frame:0,resume:false,reset:true,sourceConfig:config?{...config,returning:false}:null});
      if(disposed)return;
      if(!liveSourceConfig)position=0;
      running=false;report({phase:"stopped"});return;
    }
    await target.pause();
    if(disposed||current!==target||token!==revision)return;
    const receipt=await target.seek(0);
    if(disposed||current!==target||token!==revision)return;
    position=receipt?.sourceFrame??0;running=false;report({phase:"stopped"});
  }
  async function seek(frame){
    await cancelWaveGestures();
    ensure();if(!current)return;
    if(currentSignal?.source&&["normal","ir-window"].includes(currentSignal.mode)){
      const resume=running;
      await load(currentSignal,currentGain,{frame:Math.round(frame),resume,reset:true,sourceConfig:liveSourceResumeConfig()});
      return;
    }
    const token=revision,target=current,receipt=await target.seek(Math.round(frame));
    if(!receipt.stale&&!disposed&&current===target&&token===revision){position=receipt.sourceFrame;report({phase:"accepted"});}
  }
  async function configureLiveSource(config,{temporary=false}={}){
    const old=current,graph=currentGraph,signal=currentSignal,wasRunning=running;
    const previous=liveSourceResumeConfig();
    const frame=Math.round(config.frame??position);
    const {mapping,mode,settings}=liveSourcePlan(signal,frame,{...previous,...config},temporary);
    const priorMapping=liveSourceMapping;
    // A range edit with repeat disabled changes only the next loop selection.
    // It must not rebuild the reader or mark the ordinary history as altered.
    if(!temporary&&!priorMapping.temporary&&!previous.repeat&&!settings.repeat&&previous.speed===settings.speed&&config.frame===undefined){
      liveSourceConfig=settings;report({phase:"source-range-applied"});return {sourceFrame:position};
    }
    // A gesture stays on the existing ATF bridge while its PCM coordinate
    // mapping and processor agree. Only a true mapping/mode change stages
    // a replacement input; the convolver and its excited tail stay installed.
    const a=priorMapping.reader,b=mapping.reader;
    const sameReader=a===b||!!a?.toVirtualFrame&&!!b?.toVirtualFrame&&a.startFrame===b.startFrame&&a.endFrame===b.endFrame;
    if((temporary||priorMapping.temporary)&&sameReader&&priorMapping.mode===mode){
      const token=revision;
      let receipt;
      if(priorMapping.a!==mapping.a||priorMapping.b!==mapping.b||priorMapping.loop!==mapping.loop)
        receipt=await old.setLoopConfiguration(mapping.a,mapping.b,mapping.loop);
      if(disposed||current!==old||token!==revision||receipt?.stale)return {stale:true};
      receipt=config.frame!==undefined?await old.scrub(Math.min(mapping.reader.sourceFrames-1,mapping.frame),mapping.plan.speed):await old.setSpeed(mapping.plan.speed);
      if(disposed||current!==old||token!==revision||receipt?.stale)return {stale:true};
      if(!temporary)liveSourceConfig=settings;
      liveSourceMapping={...mapping,reader:a};
      position=mappedFrame(mapping,receipt?.sourceFrame??old.latest?.sourceFrame??mapping.frame);
      preparedForPlay=false;historyDiverged=true;
      report({phase:"source-time-applied"});return {sourceFrame:position};
    }
    const token=invalidateCandidates(),input=ctx.createGain();input.gain.value=0;
    let candidate=null,oldPaused=false,readyEvent=null,candidateError=null,renderWait=null;
    const stale=()=>disposed||token!==revision||current!==old;
    function awaitRender(requestId){
      if(stale())return Promise.resolve(null);
      if(!Number.isSafeInteger(requestId))return Promise.reject(Error("原音候補の再生要求IDが不正です"));
      if(candidateError)return Promise.reject(candidateError);
      if(readyEvent?.requestId===requestId)return Promise.resolve(readyEvent);
      return new Promise((resolve,reject)=>{
        let timer;
        const finish=(event,error)=>{
          clearTimeout(timer);candidateWaits.delete(cancel);renderWait=null;
          if(error)reject(error);else resolve(event);
        };
        const cancel=()=>finish(null);
        renderWait={requestId,resolve:e=>finish(e),reject:e=>finish(null,e)};
        candidateWaits.add(cancel);
        timer=setTimeout(()=>finish(null,Error("原音候補の実出力を確認できません")),2500);
      });
    }
    try{
      candidate=await createBridge({ctx,source:mapping.reader,sourceSampleRate:signal.sampleRate,
        startFrame:mapping.frame,speed:mapping.plan.speed,loopStartFrame:mapping.a,loopEndFrame:mapping.b,
        loopEnabled:mapping.loop,processingMode:mode,onEvent:event=>{
          if(disposed)return;
          if(!stale()&&event.type==="render-applied"&&event.running&&event.missingFramesInBlock===0){
            readyEvent=event;
            if(renderWait?.requestId===event.requestId)renderWait.resolve(event);
          }
          if(!stale()&&event.type==="fatal-error"){
            candidateError=Error(event.message);renderWait?.reject(candidateError);
          }
          if(!stale()&&event.type==="render-superseded"&&renderWait?.requestId===event.requestId)
            renderWait.reject(Error("原音候補の再生要求が置換されました"));
          if(current!==candidate)return;
          if(event.type==="progress"||event.type==="render-applied"){
            position=mappedFrame(mapping,event.sourceFrame);running=event.running&&!event.ended;
            report({event});
          }else if(event.type==="fatal-error"){running=false;report({error:event.message,event});}
        }});
      if(stale())return {stale:true};
      candidate.connect(input);input.connect(graph.input);
      // Stage the new source silently; keep the installed convolution
      // graph and its already excited tail.
      if(wasRunning){
        const receipt=await candidate.play();
        if(stale())return {stale:true};
        await awaitRender(receipt?.requestId);
        if(stale())return {stale:true};
        if(candidateError)throw candidateError;
        await old.pause();oldPaused=true;
      }
      if(stale())return {stale:true};
      releaseBranchObservation();
      old.dispose();disconnectLiveInput();liveSourceInput=input;
      current=candidate;if(!temporary)liveSourceConfig=settings;liveSourceMapping=mapping;preparedForPlay=false;
      position=mappedFrame(mapping,candidate.latest?.sourceFrame??readyEvent?.sourceFrame??mapping.frame);
      running=wasRunning;historyDiverged=historyDiverged||wasRunning||settings.speed!==1||settings.repeat||position!==frame;
      input.gain.value=1;
      report({phase:"source-time-applied"});
      return {sourceFrame:position};
    }catch(error){
      if(oldPaused&&!stale()&&wasRunning)await old.play();
      throw error;
    }finally{
      if(current!==candidate){candidate?.dispose();input.disconnect();}
    }
  }
  async function configureAxis(name,config){
    await cancelWaveGesture(name);ensure();
    if(name==="source"&&liveSourceConfig&&currentGraph)return configureLiveSource(config);
    if(!current?.configure)throw Error("この方式は独立軸を使用しません");
    return current.configure(name,config);
  }
  function setExcitation(enabled,{diverged=false}={}){
    if(typeof enabled!=="boolean")return false;
    if(!currentGraph)return current?.setExcitation?.(enabled)??false;
    if(excitationEnabled!==enabled||diverged||!enabled)preparedForPlay=false;
    if(excitationEnabled!==enabled){
      currentGraph.setExcitation(enabled,{immediate:!running});
      excitationEnabled=enabled;
    }
    historyDiverged=historyDiverged||diverged||!enabled;
    return true;
  }
  function triggerImpulse(){
    if(!currentGraph||!running||!excitationEnabled)return false;
    if(!currentGraph.triggerImpulse())return false;
    historyDiverged=true;historyReset=false;report({phase:"excitation-triggered"});return true;
  }
  function setCalibration(mode){if(!current?.setCalibration)return false;return current.setCalibration(mode);}
  function setLiveMix(mix,solo){
    if(!currentGraph)return current?.integrated?current.setMix(mix,solo):false;
    currentGraph.setMix(mix,solo);
    // The active player's snapshot owns its applied mix. A subsequent
    // history rebuild must not reuse the old selection's mix or solo.
    currentSignal={...currentSignal,mix,solo};
    if(currentHistory){
      currentHistory.wetGain=wetAmount(mix,solo)*(currentSignal.wetCalibrationScale??1);
      // Muting a restored tail must not stop its time or discard the
      // already-excited contribution. Keep the history node running.
      currentHistory.gainNode?.gain.setTargetAtTime(currentHistory.wetGain,ctx.currentTime,.005);
    }
    return true;
  }
  function setMix(mix,solo){
    if(currentSignal?.mode==="signed-mix"&&currentSignal.source?.setMix)
      return currentSignal.source.setMix(mix,solo);
    if(setLiveMix(mix,solo))return true;
    if(!current?.setMix)return false;current.setMix(mix,solo);return true;
  }
  function setVolume(value){
    if(!Number.isFinite(value)||value<0||value>1)throw RangeError("出力音量は0–100%です");
    volume.gain.setTargetAtTime(value,ctx.currentTime,.005);
  }
  function dispose(){
    if(disposed)return;disposed=true;invalidateCandidates();
    for(const gesture of waveGestures.values()){
      ++gesture.token;if(gesture.raf)cancelAnimationFrame(gesture.raf);
    }
    waveGestures.clear();armedWaveGestures.clear();disconnectLiveInput();release(current,route,currentGraph,currentHistory);
    current=null;route=null;currentGraph=null;currentHistory=null;
    for(const prior of retiring)release(prior.bridge,prior.node,prior.graph,prior.history);retiring.clear();
    releaseBranchObservation();outputTap.dispose();gain.disconnect();volume.disconnect();protection.dispose();analysisMute.disconnect();
  }
  function isWaveGestureActive(name){return waveGestures.has(name);}
  return {load,play,pause,stop,seek,configureAxis,beginWaveGesture,waveScrub,setMix,setLiveMix,setCalibration,setVolume,setExcitation,triggerImpulse,
    setIntegratedRate:rate=>current?.setIntegratedRate?.(rate),isWaveGestureActive,getOutputAnalysers:()=>outputAnalysers,hasBranchNodes:()=>!!branchNodes(),getBranchAnalysers,releaseBranchObservation,dispose,
    displayFrames(){
      const now=ctx.currentTime;
      if(current?.displayFrames){const axes=current.displayFrames(now);return {position:axes.source??position,wet:axes.wet??null};}
      const length=currentSignal?.sourceFrames??currentSignal?.channels?.[0]?.length;
      return {position:Number.isSafeInteger(length)&&length>0?
        displayAxisFrame(displayProgress,liveSourceMapping?.reader??currentSignal?.source,position,length,currentSignal.sampleRate,now,running&&liveSourceMapping?.plan.speed!==0):position,wet:null};
    },
    get state(){return {position,running,integrated:current?.integrated??null,excitation:currentGraph?{enabled:excitationEnabled,diverged:historyDiverged,
      history:historyReset?"reset-after-discontinuity":historyDiverged?"actual-only":"source-reference"}:current?.excitation??null,axes:liveSourceConfig?{source:liveSourceState()}:current?.axes,calibration:current?.calibration,wetSignal:current?.wetSignal};}};
}
