import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("pause restores a waveform gesture after a fractional speed receipt",async()=>{
  const port=18770;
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
      const speedEntered=new Promise(resolve=>{window.__speedEntered=resolve;});
      let frame=0,lastScrubFrame=null;
      const createBridge=async({ctx,startFrame})=>{
        const node=ctx.createGain();frame=startFrame;
        node.scrub=async(target)=>{lastScrubFrame=target;frame=target;return {sourceFrame:target};};
        node.setLoopConfiguration=async()=>({});
        node.setSpeed=async()=>{window.__speedEntered({sourceFrame:100089.6});return {sourceFrame:100089.6};};
        node.play=async()=>({sourceFrame:frame});
        node.pause=async()=>({sourceFrame:frame});
        node.seek=async(target)=>({sourceFrame:target});
        node.dispose=()=>{};
        return node;
      };
      const player=createPreviewPlayer(ctx,{createBridge});
      await player.load({channels:[new Float32Array(480000)],sampleRate:48000,mode:"generated"},1,
        {frame:0,resume:true,reset:true});
      player.beginWaveGesture("source");
      await player.waveScrub("source",100089,1,"hold");
      await player.waveScrub("source",100089,1,"release");
      const receipt=await speedEntered;
      await new Promise(resolve=>setTimeout(resolve,0));
      let pauseError=null;
      try{await player.pause();}catch(error){pauseError=error.message;}
      const state=player.state;
      const output={receipt,pauseError,lastScrubFrame,running:state.running,active:player.isWaveGestureActive("source")};
      player.dispose();await ctx.close();return output;
    });
    assert.deepEqual(result.receipt,{sourceFrame:100089.6},JSON.stringify(result));
    assert.equal(result.pauseError,null,JSON.stringify(result));
    assert.equal(result.lastScrubFrame,100090,JSON.stringify(result));
    assert.equal(result.running,false,JSON.stringify(result));
    assert.equal(result.active,false,JSON.stringify(result));
  }finally{await cleanupTestProcesses(browser,[server]);}
});
