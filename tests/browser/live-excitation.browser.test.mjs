import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B actual live input stop leaves the existing Wet tail, then resumes without fabricating history",async()=>{
  const port=18795,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{
      const Native=window.AudioContext;
      window.__liveConvolvers=[];
      const create=Native.prototype.createConvolver;
      Native.prototype.createConvolver=function(){const node=create.call(this);window.__liveConvolvers.push(node);return node;};
      window.AudioContext=class extends Native{constructor(options){super({...options,sampleRate:48000});}};
    });
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    // Separate the native graph's gate/tail contract from the browser
    // transport and observation path. No lowering of the live assertions.
    const offline=await page.evaluate(async()=>{
      const {createLiveConvolutionGraph}=await import("/src/live-convolution.mjs");
      const sr=48000,n=sr*2,ctx=new OfflineAudioContext(2,n,sr);
      const h=new Float32Array(sr/2);h[0]=h[h.length-1]=.5;
      const g=createLiveConvolutionGraph(ctx,{sourceChannels:1,ir:{origin:0,sampleRate:sr,channels:[h]},wet:.5});
      const x=ctx.createBuffer(1,n,sr);
      x.copyToChannel(Float32Array.from({length:n},(_,i)=>.4*Math.sin(2*Math.PI*440*i/sr)),0);
      const node=ctx.createBufferSource();node.buffer=x;node.connect(g.input);
      const split=ctx.createChannelMerger(2);g.branches.dry.connect(split,0,0);g.branches.wet.connect(split,0,1);split.connect(ctx.destination);
      const held=ctx.suspend(.75).then(()=>{g.setExcitation(false);return ctx.resume();});
      node.start();const rendered=await ctx.startRendering();await held;
      const rms=(ch,a,b)=>{const x=rendered.getChannelData(ch).subarray(Math.round(sr*a),Math.round(sr*b));return Math.sqrt(x.reduce((v,y)=>v+y*y,0)/x.length);};
      return {before:[rms(0,.65,.72),rms(1,.65,.72)],tail:[rms(0,.85,1),rms(1,.85,1)],drained:[rms(0,1.4,1.55),rms(1,1.4,1.55)]};
    });
    console.log("EXCITATION_NATIVE_OFFLINE "+JSON.stringify(offline));
    await page.evaluate(async()=>{const m=await import("/app-b/main.mjs");window.e=m.engine;});
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    await page.click("[data-source-params] > summary");
    await page.$eval("[data-source-duration]",el=>{el.value="8";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied.source.frames===384000);
    await page.select("[data-ir]","delay");
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.kind==="delay");
    await page.click("[data-ir-params] > summary");
    await page.$eval("[data-ir-duration]",el=>{el.value=".5";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied.ir.frames===24000);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>{
      const s=e.getState(),t=s.applied.timeline;
      // Comparison frame zero includes reverse pre-roll. Wait until actual
      // source excitation has run for longer than the delayed reflection.
      return s.transport.running&&(t.start+s.transport.position.frame)/t.sampleRate>.65;
    });
    await page.waitForFunction(()=>e.analysis.readBranches().status==="accepted");
    const capture=()=>page.evaluate(()=>{
      const s=e.getState(),r=e.analysis.readBranches();
      return {frame:s.transport.position.frame,gate:s.transport.excitation,revision:s.applied.revision,
        series:e.analysis.describe("wet").seriesRevision,dry:r.data?.dry.levels.map(c=>c.rms),wet:r.data?.wet.levels.map(c=>c.rms),
        contextTime:r.data?.wet.contextTime,contextRate:r.data?.sampleRate,
        kernels:window.__liveConvolvers.slice(-2).map(c=>({frames:c.buffer?.length,first:c.buffer?.getChannelData(0)[0],last:c.buffer?.getChannelData(0).at(-1)}))};
    });
    const before=await capture();assert.ok(before.dry?.some(v=>v>.05)&&before.wet?.some(v=>v>.01),JSON.stringify(before));
    // Use the actual UI action, and take an early snapshot before the .5s delay elapses.
    await page.click('[data-action="excitation"]');
    await page.waitForFunction(()=>e.getState().transport.excitation?.enabled===false);
    await new Promise(r=>setTimeout(r,95));
    const tail=await capture();
    console.log("EXCITATION_LIVE "+JSON.stringify({before,tail,offline}));
    assert.equal(tail.gate.history,"actual-only");
    assert.ok(tail.dry?.every(v=>v<.002)&&tail.wet?.some(v=>v>.01),JSON.stringify({before,tail,offline}));
    assert.ok(offline.tail[0]<.002&&offline.tail[1]>.01&&offline.drained.every(v=>v<.002),JSON.stringify(offline));
    assert.ok(tail.frame>before.frame);assert.equal(tail.series,before.series);
    await new Promise(r=>setTimeout(r,580));const drained=await capture();
    assert.ok(drained.dry?.every(v=>v<.002)&&drained.wet?.every(v=>v<.002),JSON.stringify(drained));
    await page.click('[data-action="excitation"]');
    await page.waitForFunction(()=>e.getState().transport.excitation.enabled===true);
    await new Promise(r=>setTimeout(r,100));const resumed=await capture();
    assert.ok(resumed.dry?.some(v=>v>.05)&&resumed.wet?.some(v=>v>.01),JSON.stringify(resumed));
    // A discontinuity after gated playback must never fabricate a missing
    // tail from original ungated source PCM.
    await page.click('[data-action="excitation"]');
    await page.waitForFunction(()=>e.getState().transport.excitation.enabled===false);
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!e.getState().transport.running);
    await page.evaluate(async()=>{
      const t=e.getState().applied.timeline;
      const r=await e.transport.seek({domain:"comparison",sampleRate:t.sampleRate,frame:96000});
      if(r.status!=="accepted")throw Error(JSON.stringify(r));
    });
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running&&e.analysis.readBranches().status==="accepted");
    await new Promise(r=>setTimeout(r,90));const reset=await capture();
    assert.equal(reset.gate.history,"reset-after-discontinuity");
    assert.ok(reset.dry?.every(v=>v<.002)&&reset.wet?.every(v=>v<.002),JSON.stringify(reset));
    assert.match(await page.$eval("[data-excitation-status]",el=>el.textContent),/推定復元なし/);
    await page.click('[data-action="stop"]');await page.waitForFunction(()=>e.getState().transport.position.frame===0&&!e.getState().transport.running);
    // A new unit impulse must enter the existing graph, without seeking or
    // discarding the earlier residual. Keep a long silent source passage.
    await page.select("[data-source]","impulse");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="impulse");
    await page.$eval("[data-source-duration]",el=>{el.value="8";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied.source.frames===384000);
    if(await page.evaluate(()=>!e.getState().transport.excitation.enabled))await page.click('[data-action="excitation"]');
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>{
      const s=e.getState(),t=s.applied.timeline;
      return s.transport.running&&(t.start+s.transport.position.frame)/t.sampleRate>1.1&&e.analysis.readBranches().status==="accepted";
    });
    const beforeTrigger=await page.evaluate(()=>({frame:e.getState().transport.position.frame,kernels:__liveConvolvers.length,series:e.analysis.describe("wet").seriesRevision}));
    assert.equal(await page.$eval('[data-action="trigger-impulse"]',el=>el.disabled||el.hidden),false);
    // Observe the real Wet branch after the delayed pulse, not a fixture-only
    // reconstruction or a counter of accepted trigger commands.
    await page.click('[data-action="trigger-impulse"]');
    await page.waitForFunction(()=>e.getState().transport.excitation.history==="actual-only");
    await page.waitForFunction(()=>{
      const r=e.analysis.readBranches();
      return r.status==="accepted"&&r.data.wet.levels.some(v=>v.peak>.05);
    },{timeout:2000});
    const afterTrigger=await page.evaluate(()=>({frame:e.getState().transport.position.frame,kernels:__liveConvolvers.length,series:e.analysis.describe("wet").seriesRevision}));
    // The audio tap and the transport receipt are independent observations.
    // A valid pulse can be seen before the next position receipt arrives.
    assert.ok(afterTrigger.frame>=beforeTrigger.frame,JSON.stringify({beforeTrigger,afterTrigger}));
    assert.equal(afterTrigger.kernels,beforeTrigger.kernels);assert.equal(afterTrigger.series,beforeTrigger.series);
    await page.waitForFunction(frame=>e.getState().transport.running&&e.getState().transport.position.frame>frame,{timeout:2000},beforeTrigger.frame);
    const advanced=await page.evaluate(()=>({frame:e.getState().transport.position.frame,kernels:__liveConvolvers.length,series:e.analysis.describe("wet").seriesRevision}));
    assert.ok(advanced.frame>beforeTrigger.frame);assert.equal(advanced.kernels,beforeTrigger.kernels);assert.equal(advanced.series,beforeTrigger.series);
    await page.click('[data-action="excitation"]');
    await page.waitForFunction(()=>document.querySelector('[data-action="trigger-impulse"]').disabled);
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
