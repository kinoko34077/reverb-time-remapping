import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("crossfade only accepts the current candidate play receipt; Stop cancels a pending candidate",async()=>{
  const port=18797,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage();
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto("http://127.0.0.1:"+port+"/tests/browser/blank.html"))?.ok();}catch{}
      if(!ready)await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(ready);
    const observed=await page.evaluate(async()=>{
      const {createPreviewPlayer}=await import("/src/preview-player.mjs");
      const ctx=new AudioContext();await ctx.resume();
      const bridges=[],phases=[];
      let onCandidatePlay=null;
      const createBridge=async({ctx,startFrame,onEvent})=>{
        const node=ctx.createGain(),index=bridges.length;
        let frame=startFrame;
        node.processingMode="raw";node.running=false;node.disposed=false;
        node.latest={sourceFrame:frame,outputTime:ctx.currentTime,running:false,ended:false};
        node.emit=(requestId,missing=0)=>{
          onEvent({type:"render-applied",requestId,sourceFrame:frame,outputTime:ctx.currentTime,running:node.running,missingFramesInBlock:missing});
        };
        node.play=async()=>{
          node.running=true;node.latest={sourceFrame:frame,outputTime:ctx.currentTime,running:true,ended:false};
          if(index===0)node.emit(1);else onCandidatePlay?.();
          return {requestId:1,sourceFrame:frame};
        };
        node.pause=async()=>{node.running=false;return {sourceFrame:frame};};
        node.seek=async next=>{frame=next;return {sourceFrame:frame};};
        node.dispose=()=>{node.running=false;node.disposed=true;node.disconnect();};
        bridges.push(node);return node;
      };
      const player=createPreviewPlayer(ctx,{createBridge,onState:s=>phases.push(s.phase)});
      const signal={sampleRate:ctx.sampleRate,channels:[new Float32Array(ctx.sampleRate*3)]};
      const settled=()=>new Promise(resolve=>setTimeout(resolve,0));
      try{
        await player.load(signal,1,{resume:true,reset:true});
        let entered=new Promise(resolve=>{onCandidatePlay=resolve;});
        const replacement=player.load(signal,1,{resume:true,crossfade:true});
        await entered;await settled();
        bridges[0].emit(1); // same request ID, wrong bridge
        bridges[1].emit(2); // correct bridge, wrong request ID
        bridges[1].emit(1,128); // correct request, missing PCM
        await settled();
        const early={committed:phases.includes("crossfade"),oldRunning:bridges[0].running,oldDisposed:bridges[0].disposed};
        bridges[1].emit(1);
        const committed=await replacement;
        entered=new Promise(resolve=>{onCandidatePlay=resolve;});
        const cancelled=player.load(signal,1,{resume:true,crossfade:true});
        await entered;await settled();
        await player.stop();
        const cancellationResult=await cancelled;
        return {early,committed,cancellationResult,crossfades:phases.filter(p=>p==="crossfade").length,
          candidateDisposed:bridges[2].disposed,oldDisposed:bridges[0].disposed,stopped:player.state};
      }finally{player.dispose();await ctx.close();}
    });
    assert.deepEqual(observed.early,{committed:false,oldRunning:true,oldDisposed:false});
    assert.equal(observed.committed,true);
    assert.equal(observed.oldDisposed,true);
    assert.equal(observed.cancellationResult,false);
    assert.equal(observed.candidateDisposed,true);
    assert.equal(observed.crossfades,1);
    assert.equal(observed.stopped.running,false);
    assert.equal(observed.stopped.position,0);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
