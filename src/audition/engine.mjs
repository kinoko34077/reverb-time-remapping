import {createBrowserAuditionBackend,describeSeries,readSeries,measureSeries,measureSpectrogram,measureAuditionOutput,measureAuditionBranches} from "./browser-backend.mjs";
import {SOURCE_TYPES,IR_TYPES,describeGeneratedParameters} from "../materials.mjs";
import {validateContributionSchedule} from "../integrated-reference-session.mjs";
import {secondsToFrames} from "../convolution.mjs";
import {validatePlaybackSpeed,SPEED_LIMIT} from "../../shared/atf/source-timeline.mjs";

// RTR application owner. No DOM, old controller, presentation lifecycle,
// or DSP implementation. The backend owns PCM/session/route resources.
// A candidate route remains paused until a serialized, latest-only commit.
const defaults=()=>({source:{kind:"piano-like",params:{}},ir:{kind:"dense",params:{}},
  placement:{frames:0,sampleRate:48000},strategy:"normal",irReturnStrategy:"normal",range:null,contribution:null,
  spectral:{rate:1,lastNonzero:1,reference:null,boundary:"zero",outputFrames:null,fftFrames:2048,hopFrames:256,phaseLock:true}});
const defaultMix=()=>({wet:.5,bypass:false,solo:"mix",gain:1,calibration:"natural"});
const cloneDescriptor=d=>({kind:d.kind,params:{...d.params},...(d.file?{file:d.file}:{})});
const descriptorView=d=>({kind:d.kind,params:{...d.params},name:d.file?.name??d.kind});
const settingsView=s=>({...s,source:descriptorView(s.source),ir:descriptorView(s.ir),placement:{...s.placement},range:s.range?{...s.range}:null,spectral:{...s.spectral},contribution:s.contribution?{...s.contribution}:null});
const finite=(x,a,b)=>typeof x==="number"&&Number.isFinite(x)&&x>=a&&x<=b;
const sameMaterial=(a,b)=>a===b;
const sameMaterials=(a,b)=>!!a&&!!b&&sameMaterial(a.source,b.source)&&sameMaterial(a.ir,b.ir);
// Settings records here contain only scalar domain fields. Do not treat a
// nested schedule or a different File as equivalent by JSON serialization.
const sameFields=(a,b)=>a===b||!!a&&!!b&&typeof a==="object"&&typeof b==="object"&&
  Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&Object.is(a[k],b[k]));
const sameDescriptor=(a,b)=>a===b||!!a&&!!b&&a.kind===b.kind&&a.file===b.file&&sameFields(a.params,b.params);
const isWetStrategy=s=>["wet-buffer","wet-spectral"].includes(s);
const axisConfig=a=>a?{speed:a.speed,repeat:a.repeat,rangeStartFrame:a.rangeStartFrame,rangeEndFrame:a.rangeEndFrame,loopStyle:a.loopStyle,...(a.speed===0?{frame:Math.round(a.frame)}:{})}:null;

export function createAuditionEngine({backend=createBrowserAuditionBackend()}={}){
  let requested=defaults(),mix=defaultMix(),active=null,closed=false;
  let sequence=0,revision=0,seriesRevision=0,generation=0,pending=null,pumping=null,controller=null;
  let intent="stopped",intentEpoch=0,error=null,operations=Promise.resolve();
  let playReady=false,playActivation=null;
  // The installed route owns active axes. Only while an axis is absent
  // do we retain its settings, without retaining audio resources.
  let parkedWet=null,parkedSource=null;
  const sameWetMaterials=(a,b)=>sameMaterials(a,b)&&sameFields(a.placement,b.placement);
  function wetSnapshot(owner){
    const axis=owner?.player.state.axes?.wet,t=owner?.bundle.timeline;
    return owner?.bundle.independentWet&&axis?{
      settings:owner.settings,start:t.start,length:t.length,rate:t.sampleRate,
      config:{...axisConfig(axis),frame:Math.round(axis.frame),returning:!!axis.returning,lastNonzero:owner.wetLastRate}
    }:null;
  }
  function sourceSnapshot(owner){
    const axis=owner?.player.state.axes?.source,t=owner?.bundle.timeline;
    return axis?{material:owner.settings.source,config:{...axisConfig(axis),frame:Math.round(axis.frame),
      returning:!!axis.returning,origin:t.start,rate:t.sampleRate,length:t.length}}:null;
  }
  const listeners=new Map(),slots=new Map(),pcmRevisions=new WeakMap();
  let pcmRevision=0;
  function describe(name){
    const m=describeSeries(active?.bundle,name),pcm=active?.bundle.series?.[name]?.pcm;
    if(!m||!pcm)return null;
    if(!pcmRevisions.has(pcm))pcmRevisions.set(pcm,new Map());
    const versions=pcmRevisions.get(pcm),key=JSON.stringify([name,m.domain,m.origin,m.sampleRate,m.frames]);
    if(!versions.has(key))versions.set(key,++pcmRevision);
    return {...m,seriesRevision:versions.get(key)};
  }
  const receipt=(id,status,reason)=>Object.freeze({requestId:id,status,appliedRevision:revision,...(reason?{reason}:{} )});
  const nextId=()=>++sequence;
  const unsupported=reason=>Promise.resolve(receipt(nextId(),"unsupported",reason));
  const rejected=reason=>Promise.resolve(receipt(nextId(),"rejected",reason));
  function sourceAxis(owner=active,p=owner?.player.state){
    const a=p?.axes?.source,t=owner?.bundle.timeline,s=owner?.bundle.source;
    if(!a||!t||!s)return null;
    const toSource=frame=>Math.max(0,Math.min(s.frames,Math.round(t.timeAtFrame(frame)*s.sampleRate)));
    return {domain:"source",sampleRate:s.sampleRate,frames:s.frames,frame:toSource(a.frame),speed:a.speed,repeat:a.repeat,
      gestureSpeed:a.gestureSpeed??null,start:toSource(a.rangeStartFrame),end:toSource(a.rangeEndFrame),boundary:a.repeat?a.loopStyle:"zero",returning:!!a.returning};
  }
  function transportView(p=active?.player.state){
    const t=active?.bundle.timeline;
    return {intent,running:!!p?.running,output:backend.outputState?.()??null,source:sourceAxis(active,p),integrated:p?.integrated??null,
      excitation:p?.excitation?{...p.excitation}:null,wet:p?.axes?.wet?{...p.axes.wet,lastNonzero:active.wetLastRate??1}:null,
      position:{domain:"comparison",frame:p?.position??0,sampleRate:t?.sampleRate??null}};
  }
  function stateSnapshot(transport){
    const t=active?.bundle.timeline;
    return Object.freeze({requested:{materials:settingsView(requested),mix:{...mix}},
      applied:active?{materials:settingsView(active.settings),mix:{...active.mix},revision,
        source:{...active.bundle.source},ir:{...active.bundle.ir},irRange:{...active.bundle.irRange},spectral:active.bundle.spectral?{...active.bundle.spectral}:null,contribution:active.bundle.contribution?{schedule:{...active.bundle.contribution.schedule},algorithm:active.bundle.contribution.algorithm,history:{...active.bundle.contribution.history},stats:{...active.bundle.contribution.stats}}:null,seriesRevision,
        timeline:{domain:"comparison",start:t.start,end:t.end,length:t.length,sampleRate:t.sampleRate}}:null,
      transport,
      comparisonSlots:{A:slots.has("A"),B:slots.has("B")},
      pending:[...(controller||pending?["preparation"]:[]),...(playActivation?["playback-permission"]:[])],error:error?{...error}:null});
  }
  function getState(){return stateSnapshot(transportView());}
  // The original full snapshot subscription remains the default. A view
  // may consume transport-only progress while receiving every other event
  // as a full snapshot. Material descriptors are not cloned on that path.
  function publish(progress=false){
    const p=active?.player.state;
    backend.updateOutput?.({intent,running:!!p?.running,pending:!!(controller||pending),title:active?(active.settings.source.file?.name??active.settings.source.kind):undefined});
    if(!listeners.size)return;
    const entries=[...listeners],transport=transportView(p);
    const s=!progress||entries.some(([,onProgress])=>!onProgress)?stateSnapshot(transport):null;
    for(const [listener,onProgress] of entries){try{if(progress&&onProgress)onProgress(transport);else listener(s);}catch{}}
  }
  function subscribe(listener,{onProgress}={}){
    if(typeof listener!=="function"||onProgress!==undefined&&typeof onProgress!=="function")throw TypeError("listener required");
    listeners.set(listener,onProgress);listener(getState());return ()=>listeners.delete(listener);
  }
  function serialized(fn){
    const task=operations.then(fn);operations=task.catch(()=>{});return task;
  }
  function stale(job){return closed||job.generation!==generation||job.signal.aborted;}
  const safeDispose=x=>{try{x?.dispose();}catch{}};
  function retire(route,bundle){safeDispose(route);safeDispose(bundle);}
  function enqueue(wetRestore=null,sourceRestore=null){
    invalidateScrub();
    const id=nextId();if(closed)return Promise.resolve(receipt(id,"rejected","engine disposed"));
    ++generation;controller?.abort();
    if(pending)pending.resolve(receipt(pending.id,"superseded"));
    // Compensation measures the passage selected when the operation was
    // requested, not the position after asynchronous candidate preparation.
    const calibrationTime=mix.calibration==="compensated"&&intent!=="stopped"&&
      active&&sameMaterial(active.settings.source,requested.source)?
      active.bundle.timeline.timeAtFrame(active.player.state.position):null;
    const job={id,generation,settings:requested,mix:{...mix},wetRestore,sourceRestore,calibrationTime};
    const promise=new Promise(resolve=>{job.resolve=resolve;});
    pending=job;publish();pump();return promise;
  }
  async function build(job){
    let bundle=null,player=null,owned=false,installed=false;
    const old=active;
    try{
      backend.initialize?.();
      if(stale(job))return receipt(job.id,"superseded");
      // Reuse the accepted session for finite mix-only updates. Candidate
      // selection does not mutate the old finite PCM. Progressive routes
      // may own mutable readers, so a non-live change uses a new session.
      if(old&&!old.bundle.progressive&&old.settings===job.settings)bundle=old.bundle;
      else{bundle=await backend.prepare(job.settings,{signal:job.signal,previous:old?.bundle});owned=true;}
      if(stale(job))return receipt(job.id,"superseded");
      const normalCalibrationFrame=job.calibrationTime===null?0:
        bundle.timeline.clampFrame(bundle.timeline.frameAtTime(job.calibrationTime));
      const candidate=await bundle.createRoute(job.mix,s=>{if(active?.player===player){if(s.error)error={scope:"transport",reason:s.error};publish(!s.error&&s.event?.type==="progress");}},
        {normalCalibrationFrame});
      player=candidate;
      if(stale(job))return receipt(job.id,"superseded");
      return await serialized(async()=>{
        if(stale(job))return receipt(job.id,"superseded");
        // A source gesture can continue while a same-material candidate is
        // prepared. Restore the accepted configuration before snapshotting
        // or replacing that player; do not wait on our own serialized queue.
        const scrub=takeScrubOwner();if(scrub)await cancelScrubOwner(scrub);
        if(stale(job))return receipt(job.id,"superseded");
        const previous=active,priorPosition=previous?.player.state.position??0;
        const sameSource=previous&&sameMaterial(previous.settings.source,job.settings.source);
        const time=sameSource?previous.bundle.timeline.timeAtFrame(priorPosition):bundle.timeline.timeAtFrame(0);
        const frame=intent==="stopped"||bundle.integratedLive?0:bundle.timeline.clampFrame(bundle.timeline.frameAtTime(time));
        const gate=sameSource?previous?.player.state.excitation:null;
        if(gate&&(!bundle.integratedLive||!gate.enabled||gate.diverged)){
          const accepted=await player.setExcitation?.(gate.enabled,{diverged:gate.diverged});
          if(!accepted&&!gate.enabled)throw Error("入力停止中は現在入力へのIR経路が必要です。入力再開後に切り替えてください");
        }
        // New routes already own their initial position. Avoid an extra
        // reader rebuild or worklet acknowledgement for an unchanged frame.
        if(player.state.position!==frame)await player.seek(frame);
        const priorWet=wetSnapshot(previous)??parkedWet;
        const retainedWet=priorWet&&sameWetMaterials(priorWet.settings,job.settings)?priorWet:null;
        const t=bundle.timeline;
        const sameWet=retainedWet&&retainedWet.start===t.start&&retainedWet.length===t.length&&retainedWet.rate===t.sampleRate;
        const restore=bundle.independentWet?(job.wetRestore??(sameWet?retainedWet.config:null)):null;
        if(restore){const {lastNonzero,...config}=restore;await player.configureAxis("wet",config);}
        const priorSource=sourceSnapshot(previous)??parkedSource;
        const retainedSource=job.sourceRestore?{material:job.settings.source,config:job.sourceRestore}:
          priorSource&&sameMaterial(priorSource.material,job.settings.source)?priorSource:null;
        const targetSource=player.state.axes?.source;
        // Source settings are independent of IR material and placement. Map
        // the saved comparison coordinates through their physical time.
        if(targetSource&&retainedSource){
          const saved=retainedSource.config;
          const {origin=previous.bundle.timeline.start,rate=previous.bundle.timeline.sampleRate,length=previous.bundle.timeline.length,...config}=saved;
          const toNew=f=>bundle.timeline.clampFrame(bundle.timeline.frameAtTime((origin+f)/rate));
          const full=config.rangeStartFrame===0&&config.rangeEndFrame===length;
          const start=full?0:toNew(config.rangeStartFrame),end=full?bundle.timeline.length:toNew(config.rangeEndFrame);
          if(start>=end)throw Error("原音反復範囲を新しい比較座標へ移せません");
          const anchor=intent==="stopped"?frame:config.frame===undefined?frame:toNew(config.frame);
          if(config.speed!==targetSource.speed||config.repeat!==targetSource.repeat||start!==targetSource.rangeStartFrame||end!==targetSource.rangeEndFrame||config.loopStyle!==targetSource.loopStyle||anchor!==targetSource.frame||!!config.returning!==!!targetSource.returning){
            await player.configureAxis("source",{...config,rangeStartFrame:start,rangeEndFrame:end,frame:anchor});
          }
        }
        if(stale(job))return receipt(job.id,"superseded");
        // Old audio remains active until the candidate is prepared/seeked.
        // The existing player owns the audio safety graph. This first
        // handoff is pause/start, not a claimed sample-continuous crossfade.
        const wasRunning=!!previous?.player.state.running;
        if(wasRunning)await previous.player.pause();
        if(stale(job)){
          if(wasRunning&&intent==="playing"&&playReady&&!closed)await previous.player.play();
          return receipt(job.id,"superseded");
        }
        try{
          const epoch=intentEpoch;
          if(intent==="playing"&&playReady){
            const accepted=await player.play();
            if(!accepted)throw Error("candidate playback rejected");
            if(epoch!==intentEpoch||intent!=="playing")await player.pause();
          }
          if(stale(job)){
            await player.pause();
            if(wasRunning&&intent==="playing"&&playReady&&!closed)await previous.player.play();
            return receipt(job.id,"superseded");
          }
        }catch(e){
          if(wasRunning&&intent==="playing"&&playReady&&!closed)await previous.player.play();
          throw e;
        }
        // Apply the latest independent master volume, even if preparation
        // began before a volume edit. Never replay an outdated play intent.
        player.setVolume(mix.gain);
        if(previous?.bundle!==bundle)++seriesRevision;
        // Commit only with the accepted candidate; a failed or superseded
        // preparation must never erase the old axis or its parked settings.
        parkedWet=bundle.independentWet?null:retainedWet;
        // Unlike an absent Wet reference, the common Source passage can
        // still advance on a non-independent route. Retain a fixed anchor,
        // but never rewind a moving source to its pre-switch cursor.
        parkedSource=targetSource||!retainedSource?null:{
          ...retainedSource,config:{...retainedSource.config,
            frame:retainedSource.config.speed===0?retainedSource.config.frame:undefined}
        };
        active={bundle,player,settings:job.settings,mix:{...job.mix,gain:mix.gain},wetLastRate:restore?.lastNonzero??1};
        // A/B stores settings for the accepted material pair, not a file
        // library. An incompatible slot cannot be recalled by this API.
        // Retire it only after a successful handoff, never on a candidate.
        for(const [slot,saved] of slots)if(!sameMaterials(saved.settings,active.settings))slots.delete(slot);
        installed=true;++revision;error=null;
        if(previous)retire(previous.player,previous.bundle===bundle?null:previous.bundle);
        publish();return receipt(job.id,"accepted");
      });
    }catch(e){
      if(stale(job))return receipt(job.id,"superseded");
      error={scope:"preparation",reason:String(e?.message??e)};publish();return receipt(job.id,"failed",error.reason);
    }finally{if(!installed)retire(player,owned?bundle:null);}
  }
  function pump(){
    if(pumping||!pending||closed)return;
    pumping=(async()=>{
      while(pending&&!closed){
        const job=pending;pending=null;const aborter=new AbortController();controller=aborter;job.signal=aborter.signal;publish();
        const result=await build(job);controller=null;job.resolve(result);publish();
      }
    })().finally(()=>{pumping=null;if(pending&&!closed)pump();});
  }
  const settled=()=>!!active&&active.settings===requested&&!pending&&!controller&&!error&&sameFields(active.mix,mix);
  const unchanged=()=>Promise.resolve(receipt(nextId(),"accepted"));
  function updateSettings(patch){
    if(closed)return rejected("engine disposed");
    // Only a fully accepted, identical operation is a no-op. A failed or
    // unapplied request remains retryable and must not be reported accepted.
    if(settled()&&Object.entries(patch).every(([k,v])=>k==="source"||k==="ir"?
      sameDescriptor(requested[k],v):["placement","range","spectral"].includes(k)?
      sameFields(requested[k],v):Object.is(requested[k],v)))return unchanged();
    requested={...requested,...patch};return enqueue();
  }
  function select(which,d){
    const allowed=which==="source"?SOURCE_TYPES:IR_TYPES;
    if(!d||(!d.file&&!allowed.includes(d.kind))||d.params&&typeof d.params!=="object")
      return rejected("invalid material descriptor");
    return updateSettings({[which]:cloneDescriptor(d),...(["integrated-reference","integrated-live"].includes(requested.strategy)?{strategy:"normal",contribution:null}:{}),...(which==="ir"?{range:null,spectral:{...requested.spectral,reference:null,outputFrames:null}}:{})});
  }
  function updateParams(which,patch){
    if(!patch||typeof patch!=="object")return rejected("invalid material parameters");
    const prior=requested[which];if(prior.file)return unsupported("file parameters are not generated preset parameters");
    return select(which,{kind:prior.kind,params:{...prior.params,...patch}});
  }
  function command(fn){
    const id=nextId();return serialized(async()=>{
      if(closed)return receipt(id,"rejected","engine disposed");
      try{await fn();publish();return receipt(id,"accepted");}
      catch(e){error={scope:"transport",reason:String(e?.message??e)};publish();return receipt(id,"failed",error.reason);}
    });
  }
  function transportIntent(value){
    invalidateScrub();
    if(closed)return rejected("engine disposed");
    if(value==="playing"&&intent==="playing"&&playReady&&active?.player.state.running)
      return Promise.resolve(receipt(nextId(),"accepted"));
    playActivation?.abort();playActivation=null;
    intent=value;const epoch=++intentEpoch;
    if(value!=="playing"){
      playReady=false;publish();
      return command(async()=>{
        if(epoch!==intentEpoch||!active)return;
        if(value==="stopped"){await active.player.stop();if(parkedWet)parkedWet={...parkedWet,config:{...parkedWet.config,frame:0,returning:false}};if(parkedSource)parkedSource={...parkedSource,config:{...parkedSource.config,frame:undefined,returning:false}};if(active.bundle.integratedLive)error=null;}
        else await active.player.pause();
      });
    }
    // Invoke resume in the Play interaction itself. Do not hold the
    // preparation pump or the serialized transport queue while it is pending.
    const attempt=new AbortController();playActivation=attempt;
    let activation;
    try{activation=Promise.resolve(backend.activate());}catch(reason){activation=Promise.reject(reason);}
    const cancelled=new Promise(resolve=>attempt.signal.addEventListener("abort",()=>resolve({cancelled:true}),{once:true}));
    publish();
    return Promise.race([activation.then(()=>({ok:true}),reason=>({reason})),cancelled]).then(result=>{
      if(closed||epoch!==intentEpoch||result.cancelled)return receipt(nextId(),"superseded");
      playActivation=null;
      if(!result.ok){
        playReady=false;intent="paused";error={scope:"transport",reason:String(result.reason?.message??result.reason)};
        publish();return receipt(nextId(),"failed",error.reason);
      }
      playReady=true;publish();
      if(!active&&!controller&&!pending)return enqueue();
      return command(async()=>{
        if(epoch!==intentEpoch||!active||active.player.state.running)return;
        if(!await active.player.play())throw Error("playback rejected");
      });
    });
  }
  function seek(position,{linked=false}={}){
    const t=active?.bundle.timeline;
    const absolute=linked&&position?.domain==="comparison-time";
    if(!t||(absolute?!Number.isFinite(position.seconds):!Number.isSafeInteger(position?.frame)||position.frame<0))return rejected("invalid seek coordinate");
    const owner=active,source=owner.bundle.source;
    let frame;
    if(absolute)frame=t.clampFrame(t.frameAtTime(position.seconds));
    else if(position.domain==="comparison"&&position.sampleRate===t.sampleRate&&position.frame<=t.length)frame=position.frame;
    else if(position.domain==="source"&&position.sampleRate===source.sampleRate&&position.frame<=source.frames)
      frame=t.clampFrame(t.frameAtTime(position.frame/source.sampleRate));
    else return rejected("seek coordinate does not match applied source or comparison");
    if(owner.bundle.integratedLive)return unsupported("T3 source seek would discard actual history; use Stop to reset");
    invalidateScrub();
    return command(async()=>{if(active!==owner)throw Error("seek coordinate revision changed");if(!linked&&owner.bundle.independentWet&&position.domain==="source")await owner.player.configureAxis("source",{frame});else await owner.player.seek(frame);if(intent==="stopped")intent="paused";});
  }
  function canLiveMix(next=mix){
    return !!(active&&!pending&&!controller&&active.settings===requested&&
      (active.bundle.liveMix??(active.bundle.progressive&&active.settings.placement.frames>=0&&["normal","ir-window"].includes(active.settings.strategy)))&&
      next.calibration==="natural"&&active.mix.calibration==="natural"&&typeof active.player.setLiveMix==="function");
  }
  function updateMix(patch,{liveOnly=false}={}){
    if(closed)return rejected("engine disposed");
    const previous=mix,next={...mix,...patch};
    if(liveOnly&&!canLiveMix(next))return unsupported("continuous mix unavailable on this route");
    if(settled()&&sameFields(next,mix))return unchanged();
    mix=next;
    if(Object.keys(patch).length===1&&"gain" in patch){
      const id=nextId();
      if(active){active.player.setVolume(mix.gain);active.mix={...active.mix,gain:mix.gain};++revision;}
      publish();return Promise.resolve(receipt(id,"accepted"));
    }
    if(canLiveMix()&&(active.bundle.independentWet?active.player.setMix(mix.wet,mix.bypass?"dry":mix.solo):active.player.setLiveMix(mix.wet,mix.bypass?"dry":mix.solo))){
      const id=nextId();active.mix={...mix};++revision;publish();return Promise.resolve(receipt(id,"accepted"));
    }
    if(liveOnly){mix=previous;return unsupported("continuous mix unavailable on this route");}
    return enqueue();
  }
  function cancel(scope="preparation"){
    const id=nextId();if(scope!=="preparation")return receipt(id,"unsupported","scope unavailable");
    ++generation;controller?.abort();if(pending){pending.resolve(receipt(pending.id,"superseded"));pending=null;}
    if(active){requested=active.settings;mix={...active.mix};}
    if(error?.scope==="preparation")error=null;
    publish();return receipt(id,"accepted");
  }
  function spectralPatch(patch){
    if(requested.strategy!=="ir-spectral")return unsupported("select finite IR time processing first");
    return updateSettings({spectral:{...requested.spectral,...patch}});
  }
  function setRate(value){
    if(requested.strategy==="integrated-live")return editIR({rate:value});
    try{const rate=validatePlaybackSpeed(value);return spectralPatch({rate,...(rate===0?{}:{lastNonzero:rate})});}
    catch(e){return rejected(e.message);}
  }
  function setReference(p){
    if(p?.axis!=="ir"||!active||p.sampleRate!==active.bundle.ir.sampleRate||!Number.isSafeInteger(p.frame)||p.frame<0||p.frame>=active.bundle.ir.frames)return rejected("invalid IR reference");
    const r=requested.range;
    if(requested.spectral.boundary!=="zero"&&r&&(p.frame<r.start||p.frame>=r.end))return rejected("reference outside repeated range");
    return spectralPatch({reference:p.frame});
  }
  function setRange(p){
    if(requested.strategy==="integrated-live")return unsupported("T3 live range changes require retained-history mapping");
    if(isWetStrategy(requested.strategy)||requested.strategy==="integrated-reference")return unsupported("select the IR target first");
    if(p?.axis!=="ir"||!active||p.sampleRate!==active.bundle.ir.sampleRate||!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<0||p.end<=p.start||p.end>active.bundle.ir.frames)return rejected("invalid IR range");
    const sp=requested.spectral,reference=sp.reference;
    return updateSettings({range:{...p},spectral:{...sp,reference:reference===null?null:Math.max(p.start,Math.min(p.end-1,reference))}});
  }
  function setBoundary(boundary){
    if(!["zero","repeat","pingpong"].includes(boundary))return rejected("invalid boundary");
    const range=requested.range,ref=requested.spectral.reference;
    return spectralPatch({boundary,reference:boundary!=="zero"&&range&&ref!==null?Math.max(range.start,Math.min(range.end-1,ref)):ref});
  }
  // Ordinary controls describe the requested IR operation, not a sequence
  // of strategy selection followed by a second preparation. The advanced
  // strategy selector remains explicit and reverse placement is non-equivalent.
  function editIR(patch){
    if(!patch||typeof patch!=="object"||!Object.keys(patch).length||
      Object.keys(patch).some(k=>!["range","reference","rate","boundary","freeze"].includes(k)))
      return rejected("invalid IR edit");
    if(!active||active.settings.ir!==requested.ir)return rejected("IR material not applied");
    if(requested.strategy==="integrated-live"){
      const owner=active,v=owner.player.state.integrated;
      if(!v||owner.settings!==requested||Object.keys(patch).some(k=>!["rate","freeze"].includes(k))||Object.hasOwn(patch,"rate")&&Object.hasOwn(patch,"freeze"))return unsupported("T3 live currently supports age rate and freeze only");
      let rate;try{rate=Object.hasOwn(patch,"freeze")?(typeof patch.freeze==="boolean"?(patch.freeze?0:v.lastNonzero):(()=>{throw Error("invalid freeze")})()):validatePlaybackSpeed(patch.rate);}catch(error){return rejected(error.message);}
      return command(async()=>{if(active!==owner)throw Error("T3 route changed");await owner.player.setIntegratedRate(rate);++revision;error=null;});
    }
    if(isWetStrategy(requested.strategy)||requested.strategy==="integrated-reference")return unsupported("select the IR target first");
    const ir=active.bundle.ir,prior=requested.strategy,hasRange=Object.hasOwn(patch,"range");
    let range=prior==="normal"?null:requested.range??(prior==="ir-window"?active.bundle.irRange:null);
    if(hasRange){
      const p=patch.range;
      if(p?.axis!=="ir"||p.sampleRate!==ir.sampleRate||!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<0||p.end<=p.start||p.end>ir.frames)
        return rejected("invalid IR range");
      range={...p};
    }
    // Linear IR selection and placement are independent: crop first, then
    // choose signed T2 placement. Neither operation selects a spectral algorithm.
    if(["normal","ir-window","reverse"].includes(prior)&&
       Object.keys(patch).every(k=>k==="range"||k==="rate")&&
       (!Object.hasOwn(patch,"rate")||[1,-1].includes(patch.rate))){
      const selected=range&&(range.start!==0||range.end!==ir.frames)?range:null;
      const direction=patch.rate??(prior==="reverse"?-1:1);
      return updateSettings({strategy:direction<0?"reverse":selected?"ir-window":"normal",range:selected,
        spectral:{...requested.spectral,rate:1,lastNonzero:1,reference:null,boundary:"zero"}});
    }
    if(prior==="reverse")return unsupported("逆配置の非等速・参照・反復は未対応。有限IR再合成とは別処理です");
    const timeEdit=Object.hasOwn(patch,"reference")||
      (Object.hasOwn(patch,"rate")&&(prior==="ir-spectral"||patch.rate!==1))||
      (Object.hasOwn(patch,"boundary")&&(prior==="ir-spectral"||patch.boundary!=="zero"))||
      (Object.hasOwn(patch,"freeze")&&(prior==="ir-spectral"||patch.freeze!==false));
    const strategy=timeEdit||prior==="ir-spectral"?"ir-spectral":hasRange?"ir-window":prior;
    const sp={...requested.spectral,...(prior==="ir-spectral"?{}:{rate:1,lastNonzero:1,reference:null,boundary:"zero"})};
    if(Object.hasOwn(patch,"rate")&&Object.hasOwn(patch,"freeze"))return rejected("rate and freeze conflict");
    if(Object.hasOwn(patch,"rate")){
      try{sp.rate=validatePlaybackSpeed(patch.rate);}catch(e){return rejected(e.message);}
      if(sp.rate!==0)sp.lastNonzero=sp.rate;
    }
    if(Object.hasOwn(patch,"freeze")){
      if(typeof patch.freeze!=="boolean")return rejected("invalid freeze state");
      sp.rate=patch.freeze?0:sp.lastNonzero;
    }
    if(Object.hasOwn(patch,"boundary")){
      if(!["zero","repeat","pingpong"].includes(patch.boundary))return rejected("invalid boundary");
      sp.boundary=patch.boundary;
    }
    if(Object.hasOwn(patch,"reference")){
      const p=patch.reference;
      if(p?.axis!=="ir"||p.sampleRate!==ir.sampleRate||!Number.isSafeInteger(p.frame)||p.frame<0||p.frame>=ir.frames)
        return rejected("invalid IR reference");
      if(range&&sp.boundary!=="zero"&&(p.frame<range.start||p.frame>=range.end))return rejected("reference outside repeated range");
      sp.reference=p.frame;
    }else if(range&&sp.reference!==null&&(hasRange||sp.boundary!=="zero"))
      sp.reference=Math.max(range.start,Math.min(range.end-1,sp.reference));
    if(active.settings===requested&&!pending&&!controller&&
      (prior==="normal"||prior==="ir-window")&&!timeEdit&&
      (!hasRange||(prior==="normal"&&range.start===0&&range.end===ir.frames)||
        (prior==="ir-window"&&range.start===active.bundle.irRange.start&&range.end===active.bundle.irRange.end)))
      return Promise.resolve(receipt(nextId(),"accepted"));
    return updateSettings({strategy,range,spectral:sp});
  }
  function setContributionReference(value){
    if(closed||!active||active.bundle.progressive||active.settings.source!==requested.source||active.settings.ir!==requested.ir)
      return rejected("finite applied source and IR required");
    if(mix.calibration!=="natural")return rejected("finite contribution reference supports natural Mix only");
    try{
      const {frames:sourceFrames,sampleRate}=active.bundle.source;
      const delay=secondsToFrames(requested.placement.frames/requested.placement.sampleRate,sampleRate);
      const contribution=validateContributionSchedule(value,{sourceFrames,sampleRate,delay});
      return updateSettings({strategy:"integrated-reference",contribution});
    }catch(e){return rejected(e.message);}
  }
  function setStrategy(strategy){
    if(strategy==="integrated-live"){
      if(!active||active.bundle.progressive||requested.placement.frames!==0||mix.calibration!=="natural")return rejected("T3 live requires finite sparse input, zero placement and natural Mix");
      if(requested.strategy===strategy&&active.settings===requested)return Promise.resolve(receipt(nextId(),"accepted"));
      const irReturnStrategy=["integrated-live","integrated-reference"].includes(requested.strategy)||isWetStrategy(requested.strategy)?requested.irReturnStrategy:requested.strategy;
      return updateSettings({strategy,contribution:null,irReturnStrategy});
    }
    if(!["normal","reverse","ir-window","ir-spectral","wet-buffer","wet-spectral"].includes(strategy))return unsupported("strategy pending");
    if(isWetStrategy(strategy)&&mix.calibration!=="natural")return rejected("independent Wet time uses natural Mix");
    if(isWetStrategy(strategy)&&active?.bundle.progressive&&active.settings.source===requested.source&&requested.placement.frames/requested.placement.sampleRate>60)return unsupported("constructed Wet delay exceeds the shared reader capability");
    const irReturnStrategy=isWetStrategy(strategy)?
      (isWetStrategy(requested.strategy)||["integrated-reference","integrated-live"].includes(requested.strategy)?requested.irReturnStrategy:requested.strategy):strategy;
    return updateSettings({strategy,contribution:null,irReturnStrategy});
  }
  function setTarget(target){
    if(target==="wet")return isWetStrategy(requested.strategy)?Promise.resolve(receipt(nextId(),"accepted")):setStrategy("wet-spectral");
    if(target==="contribution")return setStrategy("integrated-live");
    if(target==="ir")return isWetStrategy(requested.strategy)||["integrated-reference","integrated-live"].includes(requested.strategy)?setStrategy(requested.irReturnStrategy??"normal"):Promise.resolve(receipt(nextId(),"accepted"));
    return unsupported("target pending");
  }
  // The UI submits ordinary time intent; only the engine selects its
  // acoustic target and distinguishes T2 placement from time remapping.
  function ordinaryDirection(){
    return !isWetStrategy(active?.settings.strategy)&&["normal","ir-window","reverse"].includes(requested.strategy);
  }
  function editTargetTime(patch){
    if(!patch||typeof patch!=="object"||Array.isArray(patch)||!Object.keys(patch).length)
      return rejected("invalid reverb time edit");
    const wet=isWetStrategy(active?.settings.strategy),ordinary=ordinaryDirection();
    if(Object.hasOwn(patch,"direction")){
      const direction=patch.direction;
      if(Object.keys(patch).length!==1||![1,-1].includes(direction))return rejected("invalid reverb direction");
      const last=ordinary?1:(active?.player.state.integrated?.lastNonzero??
        (wet?(active.wetLastRate??1):requested.strategy==="ir-spectral"?requested.spectral.lastNonzero:1));
      patch={rate:direction*Math.abs(last)};
    }
    return wet?editWet(patch):editIR(patch);
  }
  function editWet(patch){
    const owner=active,axis=owner?.player.state.axes?.wet,t=owner?.bundle.timeline;
    if(!owner?.bundle.independentWet||!axis||owner.settings!==requested||!t)return unsupported("independent Wet target unavailable");
    if(!patch||!Object.keys(patch).length||Object.keys(patch).some(k=>!["range","reference","rate","boundary","freeze"].includes(k)))return rejected("invalid Wet edit");
    const config={};
    try{
      if(Object.hasOwn(patch,"rate"))config.speed=validatePlaybackSpeed(patch.rate);
      if(Object.hasOwn(patch,"freeze")){
        if(typeof patch.freeze!=="boolean"||Object.hasOwn(patch,"rate"))return rejected("invalid Wet freeze");
        config.speed=patch.freeze?0:owner.wetLastRate;
      }
      if(Object.hasOwn(patch,"range")){
        const p=patch.range;
        if(p?.axis!=="wet"||p.sampleRate!==t.sampleRate||!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<0||p.start>=p.end||p.end>t.length)return rejected("invalid Wet range");
        config.rangeStartFrame=p.start;config.rangeEndFrame=p.end;
      }
      if(Object.hasOwn(patch,"reference")){
        const p=patch.reference;
        if(p?.axis!=="wet"||p.sampleRate!==t.sampleRate||!Number.isSafeInteger(p.frame)||p.frame<0||p.frame>=t.length)return rejected("invalid Wet reference");
        config.frame=p.frame;
      }
      if(Object.hasOwn(patch,"boundary")){
        if(!["zero","repeat","pingpong"].includes(patch.boundary))return rejected("invalid Wet boundary");
        config.repeat=patch.boundary!=="zero";config.loopStyle=patch.boundary==="pingpong"?"pingpong":"repeat";
      }
    }catch(e){return rejected(e.message);}
    invalidateScrub();
    return command(async()=>{
      if(active!==owner||requested!==owner.settings)throw Error("Wet axis revision changed");
      const result=await owner.player.configureAxis("wet",config);
      if(result?.stale)throw Error("Wet edit superseded");
      if(config.speed!==undefined&&config.speed!==0)owner.wetLastRate=config.speed;
      if(intent==="stopped")intent="paused";
      ++revision;error=null;
    });
  }
  // One in-flight and one latest gesture transaction. The player owns
  // temporary speed/inertia and restoration; this API owns generation and
  // command ordering. Do not queue one route rebuild per pointer event.
  let scrubEpoch=0,scrubPending=null,scrubPumping=false,scrubOwner=null;
  function axisAvailable(name,owner=active){
    return !!owner?.player.state.axes?.[name]&&(name==="source"?sameMaterial(owner.settings.source,requested.source):owner.settings===requested);
  }
  function canScrub(name){return axisAvailable(name)&&intent==="playing"&&active.player.state.running&&typeof active.player.waveScrub==="function";}
  function takeScrubOwner(){
    ++scrubEpoch;
    if(scrubPending){scrubPending.resolve(receipt(scrubPending.id,"superseded"));scrubPending=null;}
    const prior=scrubOwner;scrubOwner=null;return prior;
  }
  async function cancelScrubOwner(prior){
    if(prior&&active===prior.owner)await prior.owner.player.waveScrub(prior.name,undefined,0,"cancel");
  }
  function invalidateScrub(){
    const prior=takeScrubOwner();
    if(prior)void serialized(()=>cancelScrubOwner(prior)).catch(()=>{});
  }
  function scrubAxis(name,input){
    if(!input||!["move","hold","release","cancel"].includes(input.phase)||!Number.isSafeInteger(input.gesture)||input.gesture<1)
      return rejected("invalid axis gesture");
    const owner=active,t=owner?.bundle.timeline;
    const series=describe(name);
    if(!t||!axisAvailable(name,owner))return unsupported("independent axis unavailable");
    if(input.phase!=="cancel"&&(!canScrub(name)||!series||input.sampleRate!==series.sampleRate||input.seriesRevision!==series.seriesRevision||
       !Number.isSafeInteger(input.frame)||input.frame<0||input.frame>=series.frames||!Number.isFinite(input.speed)||Math.abs(input.speed)>SPEED_LIMIT))
      return rejected("invalid or inactive axis gesture coordinate");
    const frame=name==="source"&&input.phase!=="cancel"?Math.min(t.length-1,t.clampFrame(t.frameAtTime(input.frame/series.sampleRate))):input.frame;
    const id=nextId(),job={...input,frame,name,id,owner,epoch:scrubEpoch};
    if(scrubPending&&input.phase==="cancel"&&(scrubPending.owner!==owner||scrubPending.name!==name||scrubPending.gesture!==input.gesture))
      return Promise.resolve(receipt(id,"superseded"));
    if(scrubPending)scrubPending.resolve(receipt(scrubPending.id,"superseded"));
    const result=new Promise(resolve=>{job.resolve=resolve;});
    scrubPending=job;pumpScrub();return result;
  }
  function pumpScrub(){
    if(scrubPumping||!scrubPending)return;
    const job=scrubPending;scrubPending=null;scrubPumping=true;
    void serialized(async()=>{
      if(closed||active!==job.owner||job.epoch!==scrubEpoch||!axisAvailable(job.name,job.owner))return receipt(job.id,"superseded");
      const player=job.owner.player;
      try{
        const prior=scrubOwner;
        if(prior&&(prior.owner!==job.owner||prior.name!==job.name||prior.gesture!==job.gesture)){
          if(job.phase==="cancel")return receipt(job.id,"superseded");
          if(active===prior.owner)await prior.owner.player.waveScrub(prior.name,undefined,0,"cancel");
          scrubOwner=null;
        }
        if(job.epoch!==scrubEpoch||closed)return receipt(job.id,"superseded");
        if(job.phase==="cancel"){
          if(scrubOwner){scrubOwner=null;await player.waveScrub(job.name,undefined,0,"cancel");}
        }else{
          if(!canScrub(job.name))return receipt(job.id,"superseded");
          if(!scrubOwner){player.beginWaveGesture(job.name);scrubOwner={owner:job.owner,name:job.name,gesture:job.gesture,lastFrame:null};}
          const gesture=scrubOwner;
          if(job.phase==="release"){
            // A coalesced final movement must reach the audio owner before release.
            if(gesture.lastFrame!==job.frame)await player.waveScrub(job.name,job.frame,job.speed,"move");
            if(job.epoch!==scrubEpoch)return receipt(job.id,"superseded");
            await player.waveScrub(job.name,job.frame,job.speed,"release");
            // Keep ownership through the asynchronous inertia so a new
            // gesture or regular transport operation can cancel it.
          }else{
            await player.waveScrub(job.name,job.frame,job.speed,job.phase);gesture.lastFrame=job.frame;
          }
        }
        publish();return receipt(job.id,job.epoch===scrubEpoch?"accepted":"superseded");
      }catch(error){
        if(job.epoch!==scrubEpoch||closed)return receipt(job.id,"superseded");
        try{await player.waveScrub(job.name,undefined,0,"cancel");}catch{}
        scrubOwner=null;
        return receipt(job.id,"failed",String(error?.message??error));
      }
    }).then(job.resolve,err=>job.resolve(receipt(job.id,"failed",String(err?.message??err))))
      .finally(()=>{scrubPumping=false;pumpScrub();});
  }
  function sourceTimeAvailable(){return axisAvailable("source")&&!!sourceAxis();}
  function editSourceTime(patch){
    if(!sourceTimeAvailable())return unsupported("source time control requires an independent source route");
    const owner=active,axis=sourceAxis(owner),t=owner.bundle.timeline,config={};
    const toComparison=frame=>t.clampFrame(t.frameAtTime(frame/axis.sampleRate));
    try{
      if(Object.hasOwn(patch,"speed")){
        config.speed=validatePlaybackSpeed(patch.speed);
        // The signed comparison may contain leading/tail silence. Freeze or
        // reverse from a source boundary must select actual source PCM.
        const local=owner.player.state.axes.source.frame,lo=toComparison(0),hi=toComparison(axis.frames);
        if(config.speed<=0&&(local<lo||local>=hi))config.frame=Math.max(lo,Math.min(hi-1,Math.round(local)));
      }
      if(Object.hasOwn(patch,"loop")){
        const p=patch.loop;
        if(!p||p.domain!=="source"||p.sampleRate!==axis.sampleRate||!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||
           p.start<0||p.end<=p.start||p.end>axis.frames||!["zero","repeat","pingpong"].includes(p.boundary))return rejected("invalid source loop coordinate");
        config.rangeStartFrame=toComparison(p.start);config.rangeEndFrame=toComparison(p.end);
        if(config.rangeStartFrame>=config.rangeEndFrame)return rejected("source loop below processing resolution");
        config.repeat=p.boundary!=="zero";config.loopStyle=p.boundary==="pingpong"?"pingpong":"repeat";
      }
    }catch(error){return rejected(error.message);}
    invalidateScrub();
    return command(async()=>{
      if(active!==owner||!sourceTimeAvailable())throw Error("source axis revision changed");
      const result=await owner.player.configureAxis("source",config);
      if(result?.stale)throw Error("source time edit superseded");
      if(intent==="stopped")intent="paused";
      ++revision;if(error?.scope!=="preparation")error=null;
    });
  }
  function setExcitation(enabled){
    if(typeof enabled!=="boolean")return rejected("invalid excitation state");
    const owner=active;
    if(!owner?.player.state.excitation||typeof owner.player.setExcitation!=="function")return unsupported("live input route unavailable");
    return command(async()=>{
      if(active!==owner||!await owner.player.setExcitation(enabled))throw Error("excitation route changed");
      ++revision;error=null;
    });
  }
  function canTriggerImpulse(){return !!active&&!active.bundle.integratedLive&&active.settings.source.kind==="impulse"&&!active.settings.source.file&&active.settings===requested&&!!active.player.state.excitation&&typeof active.player.triggerImpulse==="function";}
  function triggerImpulse(){
    const owner=active;
    if(!canTriggerImpulse())return unsupported("インパルスの現在入力IR経路が必要です");
    if(!owner.player.state.running||!owner.player.state.excitation.enabled)return rejected("再生中・入力有効時に再励振できます");
    return command(async()=>{
      if(active!==owner||!canTriggerImpulse()||!owner.player.triggerImpulse())throw Error("再励振できません（入力停止・経路変更・連続要求）");
      ++revision;error=null;
    });
  }
  function capabilities(){
    const ordinaryIR=!!active&&active.settings.ir===requested.ir&&!["integrated-reference","integrated-live"].includes(requested.strategy)&&!isWetStrategy(requested.strategy);
    return Object.freeze({
    targets:active&&(!active.bundle.progressive||requested.placement.frames/requested.placement.sampleRate<=60)?["ir","wet"]:["ir"],strategies:["normal","reverse","ir-window","ir-spectral","wet-buffer","wet-spectral"],positionDomain:"comparison",
    sourceSpeed:sourceTimeAvailable(),excitation:!!active?.player.state.excitation,impulseTrigger:canTriggerImpulse(),sourceLoop:sourceTimeAvailable(),reverbRate:requested.strategy==="ir-spectral",reverbReference:requested.strategy==="ir-spectral",reverbBoundary:requested.strategy==="ir-spectral",rateLimit:SPEED_LIMIT,
    integrated:!!active?.bundle.integratedLive&&active.settings===requested,integratedAvailable:!!active&&!active.bundle.progressive&&requested.placement.frames===0&&mix.calibration==="natural",integratedReference:!!active&&!active.bundle.progressive&&active.settings.source===requested.source&&active.settings.ir===requested.ir,background:!!backend.outputState?.().mediaAvailable,spectrogram:true,liveWet:canLiveMix(),ordinaryIR,ordinaryIRTime:ordinaryIR&&requested.strategy!=="reverse",
    ordinaryDirection:ordinaryDirection(),ordinaryWet:!!active?.bundle.independentWet&&active.settings===requested,liveWetScrub:canScrub("wet"),liveSourceScrub:canScrub("source"),liveBranches:!!active?.player.hasBranchNodes?.(),
    series:Object.keys(active?.bundle.series??{}),finiteMix:active?.bundle.progressive===false&&canLiveMix()?"live":"candidate",progressiveMix:"live-natural-positive",
    protection:"fixed",reason:"Finite IR time processing; not contribution-age Freeze. Other experimental routes pending"
  });}
  function save(slot){
    if(active?.bundle.integratedLive)return unsupported("T3 live history cannot be saved in an A/B settings slot");
    if(!["A","B"].includes(slot)||!active)return rejected("comparison slot or applied material unavailable");
    const source=sourceSnapshot(active)??parkedSource;
    const {frame,...sourceConfig}=source?.config??{};
    slots.set(slot,{settings:active.settings,mix:{...active.mix},
      wet:active.bundle.independentWet?{...axisConfig(active.player.state.axes?.wet),lastNonzero:active.wetLastRate}:null,
      source:source?{...sourceConfig,...(sourceConfig.speed===0&&frame!==undefined?{frame}:{})}:null});
    publish();return Promise.resolve(receipt(nextId(),"accepted"));
  }
  function recall(slot){
    const saved=slots.get(slot);
    if(!saved||!active||!sameMaterials(saved.settings,active.settings))
      return rejected("comparison materials differ or slot unavailable");
    requested=saved.settings;mix={...saved.mix};return enqueue(saved.wet,saved.source);
  }
  async function analysis(name,request,measure){
    const owner=active,appliedRevision=revision;if(!owner)return {status:"unsupported",reason:"no applied material"};
    try{const data=await (measure==="spectrogram"?measureSpectrogram:measure?measureSeries:readSeries)(owner.bundle,name,request);
      const before=owner.bundle.series?.[name],after=active?.bundle.series?.[name];
      const sameSeries=before&&after&&before.pcm===after.pcm&&before.domain===after.domain&&before.origin===after.origin;
      return !closed&&(active===owner||sameSeries)?{status:"accepted",appliedRevision,data}:{status:"superseded"};
    }catch(e){return {status:"failed",reason:String(e?.message??e)};}
  }
  function readOutput(options={}){
    if(!active||closed)return {status:"unsupported",reason:"no applied output"};
    try{
      const data=measureAuditionOutput(active.player,options);
      return data?{status:"accepted",appliedRevision:revision,data}:{status:"unsupported",reason:"output taps unavailable"};
    }catch(e){return {status:"failed",reason:String(e?.message??e)};}
  }
  function readBranches(options={}){
    if(!active||closed||!active.player.hasBranchNodes?.())return {status:"unsupported",reason:"separate live branches unavailable"};
    if(!active.player.state.running){active.player.releaseBranchObservation?.();return {status:"unsupported",reason:"branch observation requires playback"};}
    try{
      const data=measureAuditionBranches(active.player,options);
      return data?{status:"accepted",appliedRevision:revision,data}:{status:"pending",reason:"waiting for branch PCM window"};
    }catch(e){return {status:"failed",reason:String(e?.message??e)};}
  }
  function releaseBranches(){active?.player.releaseBranchObservation?.();}
  async function dispose(){
    if(closed)return;invalidateScrub();closed=true;++generation;++intentEpoch;intent="stopped";playReady=false;playActivation?.abort();playActivation=null;controller?.abort();
    // Mute the engine-wide output immediately; pending preparation or
    // retirement must not keep the physical output playing during disposal.
    backend.updateOutput?.({intent:"stopped",running:false,pending:false});
    if(pending){pending.resolve(receipt(pending.id,"superseded"));pending=null;}
    await pumping;await operations;retire(active?.player,active?.bundle);active=null;listeners.clear();await backend.dispose();
  }
  backend.bindTransport?.({play:()=>transportIntent("playing"),pause:()=>transportIntent("paused"),stop:()=>transportIntent("stopped"),
    changed:()=>{if(!closed)publish();},seekto:seconds=>{
      const t=active?.bundle.timeline;
      if(!t||!Number.isFinite(seconds)||seconds<0)return;
      return seek({domain:"comparison",sampleRate:t.sampleRate,frame:Math.min(t.length,Math.round(seconds*t.sampleRate))});
    }});
  return Object.freeze({getState,subscribe,capabilities,retry:()=>enqueue(),cancel,dispose,
    materials:Object.freeze({describeParameters:which=>describeGeneratedParameters(which,requested[which]),selectSource:d=>select("source",d),selectIR:d=>select("ir",d),
      setSourceParams:p=>updateParams("source",p),setIRParams:p=>updateParams("ir",p)}),
    transport:Object.freeze({displayFrames:()=>active?.player.displayFrames?.()??{position:active?.player.state.position??0,wet:active?.player.state.axes?.wet?.frame??null},play:()=>transportIntent("playing"),pause:()=>transportIntent("paused"),stop:()=>transportIntent("stopped"),seek,seekCommon:p=>seek(p,{linked:true}),
      scrubSource:p=>scrubAxis("source",p),setSpeed:v=>editSourceTime({speed:v}),setLoop:v=>editSourceTime({loop:v}),
      setExcitation,triggerImpulse}),
    reverb:Object.freeze({setTarget,setStrategy,editTargetTime,editWet,scrubWet:p=>scrubAxis("wet",p),
      setContributionReference,
      setPlacement:p=>requested.strategy==="integrated-live"&&p?.frames!==0?unsupported("T3 live placement requires zero"):Number.isSafeInteger(p?.frames)&&finite(p.sampleRate,1,Infinity)?updateSettings({placement:{...p}}):rejected("invalid placement coordinate"),
      editIR,setRange,setRate,freeze:on=>typeof on==="boolean"?(requested.strategy==="integrated-live"?editIR({freeze:on}):setRate(on?0:requested.spectral.lastNonzero)):rejected("invalid freeze state"),
      setReference,setBoundary,setExperiment:patch=>{
        if(!patch||Object.keys(patch).some(k=>!["outputFrames","fftFrames","hopFrames","phaseLock"].includes(k)))return rejected("invalid experiment patch");
        const p={...requested.spectral,...patch};
        if(p.outputFrames!==null&&(!Number.isSafeInteger(p.outputFrames)||p.outputFrames<1)||![1024,2048,4096,8192].includes(p.fftFrames)||!Number.isSafeInteger(p.hopFrames)||p.hopFrames<1||p.fftFrames%p.hopFrames!==0||p.hopFrames>p.fftFrames/4||typeof p.phaseLock!=="boolean")return rejected("invalid spectral experiment");
        return spectralPatch(patch);
      }}),
    mix:Object.freeze({setWet:v=>finite(v,0,1)?updateMix({wet:v}):rejected("invalid mix"),
      setWetLive:v=>finite(v,0,1)?updateMix({wet:v},{liveOnly:true}):rejected("invalid mix"),
      setBypass:v=>typeof v==="boolean"?updateMix({bypass:v}):rejected("invalid bypass"),
      setSolo:v=>["mix","dry","wet"].includes(v)?updateMix({solo:v}):rejected("invalid solo"),
      setOutputGain:v=>finite(v,0,1)?updateMix({gain:v}):rejected("invalid gain"),
      setCalibration:v=>["natural","compensated"].includes(v)?(["integrated-reference","integrated-live"].includes(requested.strategy)||isWetStrategy(requested.strategy))&&v!=="natural"?unsupported("selected reference supports natural Mix only"):updateMix({calibration:v}):rejected("invalid calibration"),
      setProtection:()=>unsupported("fixed safety boundary")}),
    analysis:Object.freeze({describe,readOutput,readBranches,releaseBranches,readWave:r=>analysis(r.series,r,false),
      readSpectrum:r=>analysis(r.series,r,true),readSpectrogram:r=>analysis(r.series,r,"spectrogram")}),
    compare:Object.freeze({save,recall,describe:slot=>{const v=slots.get(slot);return v?{materials:settingsView(v.settings),mix:{...v.mix},wet:v.wet?{...v.wet}:null,source:v.source?{...v.source}:null}:null;}})
  });
}
