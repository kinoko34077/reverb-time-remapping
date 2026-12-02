import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("progressive replacement and resume restore convolution at the final transport frame",async()=>{
  const port=18769;
  const server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage();
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/tests/browser/blank.html`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    const result=await page.evaluate(async()=>{
      const {createPreviewPlayer}=await import("/src/preview-player.mjs");
      const ctx=new AudioContext();await ctx.resume();
      const createBufferSource=ctx.createBufferSource.bind(ctx),historyStarts=[],historyGains=[],historyGainUpdates=[];
      ctx.createBufferSource=()=>{
        const node=createBufferSource(),start=node.start.bind(node),connect=node.connect.bind(node);
        node.start=(...args)=>{if(args.length>1)historyStarts.push(args);return start(...args);};
        node.connect=target=>{
          if(target?.gain){const param=target.gain,setTarget=param.setTargetAtTime.bind(param);
            param.setTargetAtTime=(value,...args)=>{historyGainUpdates.push(value);return setTarget(value,...args);};
            historyGains.push(param);}
          return connect(target);
        };
        return node;
      };
      const createGain=ctx.createGain.bind(ctx),routeMuteTargets=[];
      ctx.createGain=()=>{
        const node=createGain(),setTarget=node.gain.setTargetAtTime.bind(node.gain);
        node.gain.setTargetAtTime=(value,...args)=>{routeMuteTargets.push(value);return setTarget(value,...args);};
        return node;
      };
      const restored=[],bridges=[],seekTargets=[],playingDuringRestore=[];
      let holdNextBridge=false,bridgeCreationEntered,releaseBridgeCreation;
      const source={sourceFrames:480000,channelCount:1,sampleRate:48000,maxReadFrames:1024,
        async read(start,count){return {startFrame:start,channels:[new Float32Array(count)]};},dispose(){}};
      const bridgeFactory=async({ctx,startFrame,onEvent})=>{
        if(holdNextBridge){
          bridgeCreationEntered();
          await new Promise(resolve=>{releaseBridgeCreation=resolve;});
        }
        const node=ctx.createGain();let frame=startFrame,running=false;
        node.processingMode="raw";
        node.latest={sourceFrame:frame,outputTime:ctx.currentTime,running,ended:false};
        node.seek=async target=>{
          if(bridges.length>1&&bridges[0].latest.running){
            const first=bridges[0],advanced=first.latest.sourceFrame+600;
            first.latest={sourceFrame:advanced,outputTime:ctx.currentTime,running:true,ended:false};
          }
          frame=target;seekTargets.push(target);node.latest={sourceFrame:frame,outputTime:ctx.currentTime,running,ended:false};return {sourceFrame:frame};};
        node.play=async()=>{running=true;frame=Math.min(source.sourceFrames,frame+12000);
          node.latest={sourceFrame:frame,outputTime:ctx.currentTime,running,ended:false};
          onEvent({type:"render-applied",requestId:1,sourceFrame:frame,outputTime:ctx.currentTime,running:true,missingFramesInBlock:0});
          return {sourceFrame:frame,requestId:1};};
        node.pause=async()=>{if(running)frame=Math.min(source.sourceFrames,frame+2400);
          running=false;node.latest={sourceFrame:frame,outputTime:ctx.currentTime,running,ended:false};return {sourceFrame:frame};};
        node.dispose=()=>{};bridges.push(node);return node;
      };
      const restore=async(_ctx,_source,_ir,targetFrame)=>{
        restored.push(targetFrame);
        playingDuringRestore.push([bridges[0]?.latest.running??false,bridges.at(-1)?.latest.running??false]);
        await new Promise(resolve=>setTimeout(resolve,20));
        return targetFrame===0?null:{startFrame:targetFrame,sampleRate:ctx.sampleRate,
          channels:[new Float32Array(ctx.sampleRate).fill(.1)]};
      };
      const player=createPreviewPlayer(ctx,{createBridge:bridgeFactory,restoreHistory:restore});
      const signal={source,sourceFrames:source.sourceFrames,sampleRate:source.sampleRate,mode:"normal",
        ir:{origin:0,sampleRate:ctx.sampleRate,channels:[Float32Array.of(.5,.25)]},mix:.5,solo:"mix",predelay:0};
      await player.load(signal,1,{frame:0,resume:true,reset:true});
      const replacement={...signal,ir:{...signal.ir,channels:[Float32Array.of(.25,.125)]}};
      await player.load(replacement,1,{frame:0,resume:true,reset:true,crossfade:true});
      const replacementFrame=player.state.position;
      const beforePause=bridges.length;
      await player.pause();const pauseFrame=player.state.position;
      const readsBeforeResume=restored.length;
      await player.play();
      const afterResume=bridges.length;
      const readsAfterResume=restored.length,resumeHistoryFrame=restored.at(-1);
      const resumedFrame=player.state.position;
      holdNextBridge=true;routeMuteTargets.length=0;
      const entered=new Promise(resolve=>{bridgeCreationEntered=resolve;});
      const stopping=player.stop();
      await entered;
      const stopMutedBeforeReplacement=routeMuteTargets.includes(0)&&!bridges.at(-1).latest.running;
      releaseBridgeCreation();holdNextBridge=false;await stopping;
      const stoppedFrame=player.state.position;
      const freshStopBridges=bridges.length,freshStopReads=restored.length;
      await player.play();
      const stopPlayReused=bridges.length===freshStopBridges&&restored.length===freshStopReads;
      await player.pause();await player.seek(12000);
      const freshSeekBridges=bridges.length,freshSeekReads=restored.length,freshSeekHistory=historyStarts.length;
      await player.play();
      const seekPlayReused=bridges.length===freshSeekBridges&&restored.length===freshSeekReads&&historyStarts.length===freshSeekHistory+1;
      const calibratedSignal={...signal,wetCalibrationScale:3};
      await player.load(calibratedSignal,1,{frame:12000,resume:true,reset:true});
      const calibratedHistoryGainBefore=historyGains.at(-1)?.value;
      player.setMix(.25,"mix");
      const calibratedHistoryGainAfter=historyGainUpdates.at(-1);
      const historyStartCount=historyStarts.length,bridgeCount=bridges.length;
      player.setLiveMix(.25,"dry");
      const mutedTail=historyGainUpdates.at(-1);
      player.setLiveMix(.25,"wet");
      const restoredTail=historyGainUpdates.at(-1);
      const liveMixKeptHistory=historyStarts.length===historyStartCount&&bridges.length===bridgeCount;
      await player.pause();await player.play();
      const resumedTailGain=historyGains.at(-1)?.value;
      const result={restored,seekTargets,playingDuringRestore,historyStarts,replacementFrame,pauseFrame,readsBeforeResume,
        readsAfterResume,bridgesBeforePause:beforePause,bridgesAfterResume:afterResume,resumeHistoryFrame,
        resumedFrame,stopMutedBeforeReplacement,stoppedFrame,stopPlayReused,seekPlayReused,calibratedHistoryGainBefore,calibratedHistoryGainAfter,
        mutedTail,restoredTail,liveMixKeptHistory,resumedTailGain};
      player.dispose();await ctx.close();return result;
    });
    assert.ok(result.replacementFrame>0,JSON.stringify(result));
    assert.ok(result.seekTargets.length>=1,JSON.stringify(result));
    assert.equal(result.restored[1],result.seekTargets.at(-1),"replacement history must follow the aligned handoff frame");
    assert.deepEqual(result.playingDuringRestore[1],[true,true],"old and replacement routes must stay running while history is prepared");
    assert.ok(result.historyStarts.length>=1&&result.historyStarts[0][1]>0&&result.historyStarts[0][1]<1,
      "history offset must be elapsed seconds inside the prepared wet tail: "+JSON.stringify(result.historyStarts));
    assert.equal(result.bridgesAfterResume,result.bridgesBeforePause+1,"resume must rebuild the live convolution route");
    assert.equal(result.resumeHistoryFrame,result.pauseFrame,"resume history must start at the accepted pause frame");
    assert.ok(result.readsAfterResume>result.readsBeforeResume,JSON.stringify(result));
    assert.ok(result.resumedFrame>result.pauseFrame,JSON.stringify(result));
    assert.ok(result.stopMutedBeforeReplacement,JSON.stringify(result));
    assert.equal(result.stoppedFrame,0,JSON.stringify(result));
    assert.equal(result.stopPlayReused,true,"Stop prepares a fresh graph; Play must not rebuild it");
    assert.equal(result.seekPlayReused,true,"paused seek prepares history once and starts it on Play");
    assert.ok(Math.abs(result.calibratedHistoryGainBefore-1.5)<1e-6,JSON.stringify(result));
    assert.ok(Math.abs(result.calibratedHistoryGainAfter-.75)<1e-6,JSON.stringify(result));
    assert.equal(result.mutedTail,0);
    assert.equal(result.restoredTail,3);
    assert.equal(result.liveMixKeptHistory,true);
    assert.equal(result.resumedTailGain,3);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
