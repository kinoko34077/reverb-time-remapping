import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("bypass gestures and Wet Spectral source use the existing pitch-preserving PV",async()=>{
  const port=18796,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.evaluateOnNewDocument(()=>{
      const Native=window.AudioWorkletNode;
      window.__processingModes=[];
      window.AudioWorkletNode=class extends Native{
        constructor(ctx,name,options){
          super(ctx,name,options);
          if(name==="audio-lab-source-pcm")window.__processingModes.push(options.processorOptions.processingMode);
        }
      };
      const original=AudioContext.prototype.createWaveShaper;
      AudioContext.prototype.createWaveShaper=function(){
        const node=original.call(this),tap=this.createAnalyser();tap.fftSize=4096;
        node.connect(tap);window.__pitchTap=tap;return node;
      };
      window.__carrier=(tap,hz)=>{
        const pcm=new Float32Array(tap.fftSize);tap.getFloatTimeDomainData(pcm);
        let re=0,im=0,total=0;
        for(let i=0;i<pcm.length;i++){
          if(!Number.isFinite(pcm[i]))return false;
          const w=.5-.5*Math.cos(2*Math.PI*i/(pcm.length-1)),v=pcm[i]*w;
          const phase=2*Math.PI*hz*i/tap.context.sampleRate;
          re+=v*Math.cos(phase);im+=v*Math.sin(phase);total+=v*v;
        }
        return total>0?Math.hypot(re,im)/Math.sqrt(total*pcm.length):0;
      };
    });
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto("http://127.0.0.1:"+port+"/app/"))?.ok();}catch{}
      if(!ready)await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(ready);
    await page.select("#source","sine");await page.select("#ir","delay");
    await page.$eval("#ir-length",e=>e.value=".1");
    await page.click("#prepare");
    const idle=()=>page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:15000});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true");await idle();
    await page.click("#bypass");await idle();
    await page.waitForFunction(()=>document.querySelector("#bypass").getAttribute("aria-pressed")==="true");
    assert.equal(await page.evaluate(()=>window.__processingModes.at(-1)),"pv","actual bypass entry selects PV");
    await page.click("#detail-toggle");
    await page.click('[data-mode="wet-spectral"]');await idle();
    assert.deepEqual(await page.evaluate(()=>window.__processingModes.slice(-2)),["pv","pv"]);
    await page.select("#solo","dry");await idle();
    const field=async(id,value)=>{
      await page.$eval("#"+id,(e,v)=>{e.value=String(v);e.dispatchEvent(new Event("change"));},value);
      await idle();
    };
    const position=()=>page.$eval("#source-seek",e=>Number(e.value));
    await field("wet-speed",0);await field("wet-seek",30000);
    for(const speed of [.5,-.5,0]){
      await field("source-seek",48000);
      await field("source-speed",speed);
      const before=await position();
      await page.click("#play");await idle();
      const acceptedAt=await page.evaluate(()=>window.__pitchTap.context.currentTime);
      await page.waitForFunction(acceptedAt=>{
        const tap=window.__pitchTap,carrier=window.__carrier;
        // The complete analyser window must follow this command, including
        // the measured output-protection lookahead and one render quantum.
        return tap.context.currentTime>=acceptedAt+(tap.fftSize+128)/tap.context.sampleRate+.006&&
          carrier(tap,440)>.35&&carrier(tap,440)>4*carrier(tap,220);
      },{timeout:5000},acceptedAt);
      if(speed!==0)await page.waitForFunction((before,speed)=>
        (Number(document.querySelector("#source-seek").value)-before)*Math.sign(speed)>1000,
        {timeout:3000},before,speed);
      else assert.equal(await position(),before,"PV freeze fixes source time");
      assert.equal(await page.$eval("#wet-seek",e=>Number(e.value)),30000);
      await page.click("#pause");await idle();
    }
    await field("source-speed",1);
    await page.click('[data-mode="wet-buffer"]');await idle();
    assert.deepEqual(await page.evaluate(()=>window.__processingModes.slice(-2)),["raw","raw"],"explicit raw comparison retained");
    await page.evaluate(async()=>{
      const {createPreviewPlayer}=await import("/src/preview-player.mjs");
      const ctx=new AudioContext();await ctx.resume();
      const sr=ctx.sampleRate,n=sr*4;
      const channels=[440,660].map(hz=>Float32Array.from({length:n},(_,i)=>.1*Math.sin(2*Math.PI*hz*i/sr)));
      const player=createPreviewPlayer(ctx);
      await player.load({channels,sampleRate:sr},1,{frame:sr*2,resume:true,reset:true,processingMode:"pv"});
      window.__gesturePitch={ctx,player,frame:sr*2};
    });
    try{
      for(const speed of [.5,-.5,0]){
        const acceptedAt=await page.evaluate(async speed=>{
          const {player,frame,ctx}=window.__gesturePitch;
          player.beginWaveGesture("source");
          await player.waveScrub("source",frame,speed,speed===0?"hold":"move");
          return ctx.currentTime;
        },speed);
        await page.waitForFunction(acceptedAt=>{
          const [l,r]=window.__gesturePitch.player.getOutputAnalysers(),carrier=window.__carrier;
          return l.context.currentTime>=acceptedAt+(l.fftSize+128)/l.context.sampleRate+.006&&
            carrier(l,440)>.3&&carrier(r,660)>.3&&carrier(l,440)>3*carrier(l,220)&&carrier(r,660)>3*carrier(r,330);
        },{timeout:5000},acceptedAt);
      }
      await page.evaluate(async()=>{
        const {player,frame}=window.__gesturePitch;
        await player.waveScrub("source",frame,0,"cancel");
      });
      await page.waitForFunction(()=>!window.__gesturePitch.player.isWaveGestureActive("source"));
      assert.equal(await page.evaluate(()=>window.__gesturePitch.player.state.running),true);
    }finally{
      await page.evaluate(async()=>{const {player,ctx}=window.__gesturePitch;player.dispose();await ctx.close();});
    }
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
