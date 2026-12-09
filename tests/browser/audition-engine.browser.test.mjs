import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("N1 headless engine loads real PCM, plays protected audio, seeks, mixes, stops and retains last-good",async()=>{
  const port=18789,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/README.md"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    const result=await page.evaluate(async()=>{
      const {createAuditionEngine}=await import("/src/audition/engine.mjs");
      const {createBrowserAuditionBackend}=await import("/src/audition/browser-backend.mjs");
      const old=AudioContext.prototype.createWaveShaper,Worklet=window.AudioWorkletNode;let tap,routeCount=0,protectionCount=0;
      window.AudioWorkletNode=class extends Worklet{constructor(...args){super(...args);routeCount++;}};
      AudioContext.prototype.createWaveShaper=function(){protectionCount++;const node=old.call(this);tap=this.createAnalyser();tap.fftSize=2048;node.connect(tap);return node;};
      const mediaElements=[],handlers=new Map(),mediaSession={playbackState:"none",setActionHandler:(name,fn)=>handlers.set(name,fn)};
      let external=false;
      const backend=createBrowserAuditionBackend({createContext:()=>new AudioContext({sampleRate:48000}),mediaSession,isExternalPause:()=>external,
        createMediaElement:()=>{const node=document.createElement("audio");node.hidden=true;document.body.append(node);mediaElements.push(node);return node;}
      });
      let lastPlayer=null,handoffProbe=null;
      const prepare=backend.prepare;
      backend.prepare=async(...args)=>{
        const bundle=await prepare(...args),create=bundle.createRoute;
        return {...bundle,async createRoute(...routeArgs){
          const player=await create(...routeArgs),pause=player.pause,seek=player.seek,play=player.play;
          player.pause=async()=>{await pause();if(handoffProbe?.old===player)handoffProbe.paused=player.state.position;};
          player.seek=async frame=>{await seek(frame);if(handoffProbe&&handoffProbe.old!==player&&handoffProbe.first===null){
            handoffProbe.first=frame;await new Promise(r=>setTimeout(r,120));
          }};
          player.play=async()=>{if(handoffProbe&&handoffProbe.old!==player)handoffProbe.started=player.state.position;return play();};
          lastPlayer=player;return player;
        }};
      };
      const e=createAuditionEngine({backend}),check=async p=>{const r=await p;if(r.status!=="accepted")throw Error(JSON.stringify(r));};
      try{
        await check(e.materials.selectSource({kind:"sine",params:{seconds:3,frequency:250}}));
        await check(e.materials.selectIR({kind:"delay",params:{seconds:.102}}));
        const t=e.getState().applied.timeline;
        await check(e.transport.seek({domain:"comparison",sampleRate:t.sampleRate,frame:12000}));
        await check(e.transport.play());await new Promise(r=>setTimeout(r,140));
        const wait=async predicate=>{const end=performance.now()+5000;while(performance.now()<end){if(predicate())return;await new Promise(r=>setTimeout(r,40));}throw Error("background state timeout "+JSON.stringify(e.getState().transport));};
        await wait(()=>e.getState().transport.output?.route==="media");
        const firstMedia=mediaElements[0],firstTrack=firstMedia.srcObject.getAudioTracks()[0];
        const resumeFrame=e.getState().transport.position.frame;
        external=true;firstMedia.pause();await wait(()=>!e.getState().transport.running&&e.getState().transport.intent==="paused");
        const backgroundPause={route:e.getState().transport.output.route,track:firstTrack.readyState,cleared:firstMedia.srcObject===null,removed:!firstMedia.isConnected};
        external=false;handlers.get("play")();await wait(()=>e.getState().transport.output?.route==="media"&&e.getState().transport.running);
        const background={pause:backgroundPause,resume:e.getState().transport.position.frame,prior:resumeFrame,newMedia:mediaElements.length===2,owned:!!mediaElements[1].srcObject,cap:e.capabilities().background};
        await new Promise(r=>setTimeout(r,100));
        const pcm=new Float32Array(tap.fftSize);tap.getFloatTimeDomainData(pcm);
        const peak=Math.max(...pcm.map(Math.abs)),before=e.getState().transport.position.frame;
        const initialRoutes=routeCount,seriesRevision=e.analysis.describe("wet").seriesRevision,live=e.capabilities().liveWet;
        const rms=()=>{const samples=new Float32Array(tap.fftSize);tap.getFloatTimeDomainData(samples);return Math.sqrt(samples.reduce((sum,v)=>sum+v*v,0)/samples.length);};
        const stable=()=>new Promise(r=>setTimeout(r,160));
        const readBranches=async()=>{
          const until=performance.now()+1200;let result;
          do{result=e.analysis.readBranches({spectrum:true});if(result.status==="accepted")return result.data;await new Promise(r=>setTimeout(r,60));}while(performance.now()<until);
          throw Error("live branch PCM unavailable "+JSON.stringify(result));
        };
        await check(e.mix.setWetLive(0));await stable();const dryRMS=rms(),dryBranches=await readBranches();
        await check(e.mix.setWetLive(1));await stable();const wetRMS=rms(),wetBranches=await readBranches();
        const branchSummary=data=>({basis:data.basis,sampleRate:data.sampleRate,frames:data.frames,
          dry:data.dry.levels,wet:data.wet.levels,carrier:data.dry.spectrum.db[Math.round(250/data.dry.spectrum.binHz)]});
        const branches={dry:branchSummary(dryBranches),wet:branchSummary(wetBranches)};e.analysis.releaseBranches();
        const reacquire=e.analysis.readBranches().status;
        e.analysis.releaseBranches();
        const after=e.getState().transport.position.frame;
        await check(e.mix.setWet(.7));
        const liveEvidence={live,initialRoutes,routeCount,dryRMS,wetRMS,branches,reacquire,after,seriesRetained:e.analysis.describe("wet").seriesRevision===seriesRevision};
        const wave=await e.analysis.readWave({series:"source",start:1000,frames:256});
        const spec=await e.analysis.readSpectrum({series:"source",centerFrame:12000,fftFrames:2048});
        // A real old Worklet keeps advancing while the candidate's first
        // seek completes. The new route must start at the old pause receipt,
        // mapped through the signed comparison origin (not the display head).
        await check(e.transport.seek({domain:"comparison",sampleRate:t.sampleRate,frame:24000}));
        const oldTimeline=e.getState().applied.timeline;
        handoffProbe={old:lastPlayer,first:null,paused:null,started:null};
        await check(e.reverb.setStrategy("reverse"));
        const newTimeline=e.getState().applied.timeline;
        const {first,paused,started}=handoffProbe;
        const handoff={first,paused,started,expected:Math.round((oldTimeline.start+paused)/oldTimeline.sampleRate*newTimeline.sampleRate)-newTimeline.start};
        handoffProbe=null;
        await check(e.reverb.setStrategy("normal"));
        const failed=await e.materials.selectSource({kind:"sine",params:{frequency:-1}});
        const retained=e.getState().applied.materials.source.params.frequency;
        await check(e.transport.stop());
        const baseline={peak,before,liveEvidence,background,handoff,mix:e.getState().applied.mix.wet,wave:wave.data?.channels[0].length,
          spec:spec.data?.db.length,failed:failed.status,retained,running:e.getState().transport.running,frame:e.getState().transport.position.frame};
        const response=await fetch("/tests/fixtures/three-minute-stereo-44k.mp3");
        if(!response.ok)throw Error("long PCM fixture unavailable");
        await check(e.materials.selectSource({file:new File([await response.blob()],"long.mp3",{type:"audio/mpeg"})}));
        const src=e.analysis.describe("source"),dry=e.analysis.describe("dry"),wet=e.analysis.describe("wet");
        const start=Math.floor(170*src.sampleRate);
        const [original,dryWindow,wetWindow]=await Promise.all([
          e.analysis.readWave({series:"source",start,frames:2048}),
          e.analysis.readWave({series:"dry",start,frames:2048}),
          e.analysis.readWave({series:"wet",start,frames:2048})
        ]);
        for(const v of [original,dryWindow,wetWindow])if(v.status!=="accepted")throw Error(JSON.stringify(v));
        const dryMatch=original.data.channels.every((c,i)=>c.every((v,j)=>v===dryWindow.data.channels[i][j]));
        const wetFinite=wetWindow.data.channels.every(c=>c.every(Number.isFinite));
        const wetEnergy=wetWindow.data.channels.reduce((sum,c)=>sum+c.reduce((s,v)=>s+v*v,0),0);
        const tail=await e.analysis.readWave({series:"dry",start:src.frames,frames:128});
        const tailSilent=tail.status==="accepted"&&tail.data.channels.every(c=>c.every(v=>v===0));
        const target=src.frames+128;
        await check(e.transport.seek({domain:"comparison",sampleRate:dry.sampleRate,frame:target}));
        const tailPosition=e.getState().transport.position.frame;
        const spectrum=await e.analysis.readSpectrogram({series:"wet",start,end:start+4096,columns:4,columnCount:4});
        await check(e.transport.stop());
        // Use the same real 3-minute MP3 and existing bounded convolution
        // cache as a constructed Wet playback source, not just analysis.
        await check(e.reverb.setStrategy("wet-buffer"));
        const independent=e.analysis.describe("wet"),at=170*src.sampleRate,anchor=Math.round(at);
        await check(e.transport.seek({domain:"source",sampleRate:src.sampleRate,frame:anchor}));
        await check(e.reverb.editTargetTime({reference:{axis:"wet",sampleRate:independent.sampleRate,frame:anchor},freeze:true}));
        await check(e.mix.setSolo("wet"));
        const hold=e.getState().transport.wet.frame,sourceStart=e.getState().transport.position.frame;
        await check(e.transport.play());
        const until=performance.now()+10000;
        while(performance.now()<until&&e.getState().transport.position.frame<sourceStart+2048)
          await new Promise(r=>setTimeout(r,50));
        const current=e.getState().transport,measured=e.analysis.readOutput();
        const playback={basis:independent.basis,frames:independent.frames,hold,held:current.wet.frame,
          sourceStart,sourceEnd:current.position.frame,rms:measured.data?.levels.map(c=>c.rms),error:e.getState().error};
        await check(e.transport.pause());
        // Signed placement is still a common comparison coordinate. Wet
        // begins at the negative origin, and Dry begins at source time 0.
        const delayFrames=-Math.round(src.sampleRate*.05);
        await check(e.reverb.setPlacement({frames:delayFrames,sampleRate:src.sampleRate}));
        const signed=e.getState().applied.timeline;
        const leading=await e.analysis.readWave({series:"dry",start:0,frames:128});
        const signedWet=await e.analysis.readWave({series:"wet",start:Math.round(170*src.sampleRate),frames:128});
        await check(e.transport.stop());
        const signedReferences=[];
        for(const mode of ["normal","reverse"]){
          await check(e.reverb.setStrategy(mode));
          await check(e.mix.setSolo("wet"));
          const m=e.analysis.describe("wet"),d=e.analysis.describe("dry"),timeline=e.getState().applied.timeline;
          const position=Math.round(170*src.sampleRate)-timeline.start;
          const a=await e.analysis.readWave({series:"wet",start:position,frames:256});
          const b=await e.analysis.readWave({series:"dry",start:position,frames:256});
          const c=await e.analysis.readWave({series:"source",start:position+timeline.start,frames:256});
          await check(e.mix.setSolo("dry"));
          const after=await e.analysis.readWave({series:"wet",start:position,frames:256});
          signedReferences.push({mode,origin:m?.origin,expected:timeline.start,bounded:m?.bounded&&d?.bounded,
            wet:a.status==="accepted"&&a.data.channels.some(ch=>ch.some(v=>v!==0)),
            dry:b.status==="accepted"&&c.status==="accepted"&&b.data.channels.every((ch,i)=>ch.every((v,j)=>v===c.data.channels[i][j])),
            unchanged:a.status==="accepted"&&after.status==="accepted"&&a.data.channels.every((ch,i)=>ch.every((v,j)=>v===after.data.channels[i][j]))});
        }
        return {...baseline,protectionCount,signedReferences,independent:{...playback,signedStart:signed.start,expectedStart:delayFrames,leadingSilent:leading.status==="accepted"&&leading.data.channels.every(c=>c.every(v=>v===0)),signedWetAccepted:signedWet.status==="accepted"},long:{bounded:src.bounded&&dry.bounded&&wet.bounded,dryBasis:dry.basis,wetBasis:wet.basis,
          frames:src.frames,wetFrames:wet.frames,dryMatch,wetFinite,wetEnergy,tailSilent,target,tailPosition,
          spectrum:spectrum.status==="accepted"?spectrum.data.results.length:0}};
      }finally{await e.dispose();AudioContext.prototype.createWaveShaper=old;window.AudioWorkletNode=Worklet;}
    });
    assert.deepEqual(result.background.pause,{route:"stopped",track:"ended",cleared:true,removed:true});
    assert.ok(result.background.newMedia&&result.background.owned&&result.background.cap&&result.background.resume>=result.background.prior,JSON.stringify(result.background));
    assert.ok(result.peak>.01&&result.peak<=.901,JSON.stringify(result));
    assert.ok(result.before>12000,JSON.stringify(result));assert.equal(result.mix,.7);
    const live=result.liveEvidence;
    assert.equal(result.handoff.started,result.handoff.expected,JSON.stringify(result.handoff));
    assert.ok(result.handoff.started>result.handoff.first+1024,JSON.stringify(result.handoff));
    assert.equal(result.protectionCount,1,"all audition routes share one final protection stage");
    assert.equal(live.live,true);assert.equal(live.routeCount,live.initialRoutes);
    assert.equal(live.seriesRetained,true);assert.ok(live.after>result.before,JSON.stringify(live));
    // A half-period delayed copy cancels the steady 250Hz input on the
    // actual wet path; the dry signal remains at its natural amplitude.
    assert.ok(live.dryRMS>.2&&live.wetRMS<.025,JSON.stringify(live));
    assert.equal(live.branches.dry.basis,"post-branch-mix-pre-master-webaudio");
    assert.equal(live.branches.dry.frames,2048);assert.equal(live.branches.dry.sampleRate,48000);
    assert.ok(live.branches.dry.dry.some(c=>c.rms>.2)&&live.branches.dry.wet.every(c=>c.rms<.001),JSON.stringify(live.branches.dry));
    assert.ok(live.branches.wet.dry.every(c=>c.rms<.001),JSON.stringify(live.branches.wet));
    assert.equal(live.reacquire,"pending");
    assert.equal(result.wave,256);assert.equal(result.spec,1025);assert.equal(result.failed,"failed");
    assert.equal(result.retained,250);assert.equal(result.running,false);assert.equal(result.frame,0);
    const long=result.long;
    assert.equal(long.bounded,true);assert.equal(long.dryBasis,"material-reference");assert.equal(long.wetBasis,"material-reference");
    assert.ok(long.wetFrames>long.frames);assert.equal(long.dryMatch,true);assert.equal(long.wetFinite,true);
    assert.ok(long.wetEnergy>0);assert.equal(long.tailSilent,true);assert.equal(long.tailPosition,long.target);assert.equal(long.spectrum,4);
    const independent=result.independent;
    assert.equal(independent.basis,"constructed-wet");assert.equal(independent.frames,long.wetFrames);
    assert.equal(independent.held,independent.hold);
    assert.ok(independent.sourceEnd>=independent.sourceStart+2048,JSON.stringify(independent));
    assert.ok(independent.rms?.some(v=>v>1e-4),JSON.stringify(independent));
    assert.equal(independent.error,null);assert.equal(independent.signedStart,independent.expectedStart);
    assert.equal(independent.leadingSilent,true);assert.equal(independent.signedWetAccepted,true);
    for(const ref of result.signedReferences){assert.equal(ref.origin,ref.expected);assert.ok(ref.bounded&&ref.wet&&ref.dry&&ref.unchanged,JSON.stringify(ref));}
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
