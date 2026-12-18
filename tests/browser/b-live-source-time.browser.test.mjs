import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B normal IR manipulates the actual live source without constructing Wet PCM",async()=>{
  const port=18803,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{
      const create=AudioContext.prototype.createConvolver;window.convolvers=0;
      const Worklet=window.AudioWorkletNode;window.worklets=0;
      window.AudioWorkletNode=class extends Worklet{constructor(...args){super(...args);window.worklets++;}};
      const offline=OfflineAudioContext.prototype.createConvolver;window.offlineConvolvers=0;
      OfflineAudioContext.prototype.createConvolver=function(){window.offlineConvolvers++;return offline.call(this);};
      AudioContext.prototype.createConvolver=function(){window.convolvers++;return create.call(this);};
    });
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.e=(await import("/app-b/main.mjs")).engine;});
    // B intentionally prepares only after a material selection or Play.
    await page.select("[data-source]","saw");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="saw"&&convolvers>0,{timeout:30000});
    const preparedCount=await page.evaluate(()=>convolvers);
    assert.equal(await page.evaluate(()=>offlineConvolvers),0,"normal preparation does not precompute Wet PCM");
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running,{timeout:30000});
    assert.equal(await page.evaluate(()=>convolvers),preparedCount,"first Play reuses the prepared live graph");
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    const reference=await page.evaluate(async()=>{
      const m=e.analysis.describe("wet"),frames=1024,start=-m.origin;
      const x=(await e.analysis.readWave({series:"source",start:0,frames})).data.channels;
      const h=(await e.analysis.readWave({series:"ir",start:0,frames})).data.channels;
      const y=(await e.analysis.readWave({series:"wet",start,frames})).data.channels;
      let error=0,peak=0;
      for(let c=0;c<y.length;c++)for(let n=0;n<frames;n++){
        let expected=0;for(let k=0;k<=n;k++)expected+=x[Math.min(c,x.length-1)][k]*h[Math.min(c,h.length-1)][n-k];
        error=Math.max(error,Math.abs(y[c][n]-expected));peak=Math.max(peak,Math.abs(expected));
      }
      return {error,peak,basis:m.basis,offlineConvolvers};
    });
    assert.equal(reference.basis,"material-reference");assert.ok(reference.offlineConvolvers>0);
    assert.ok(reference.error<=1e-6*Math.max(1,reference.peak),JSON.stringify(reference));
    // Forward IR variants must not eagerly construct a second full Wet.
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>!e.getState().transport.running&&e.getState().transport.position.frame===0);
    const beforeBand=await page.evaluate(()=>offlineConvolvers);
    await page.select("[data-ir]","band-decay");
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.kind==="band-decay");
    await page.$eval("[data-end]",el=>{el.value=".1";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied?.materials.strategy==="ir-window");
    await page.$eval("[data-rate]",el=>{el.value=".5";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied?.materials.strategy==="ir-spectral");
    assert.equal(await page.evaluate(()=>offlineConvolvers),beforeBand,"band-decay forward routes do not pre-render full Wet");
    const bandReference=await page.evaluate(async()=>{
      const m=e.analysis.describe("wet"),frames=1024,start=-m.origin;
      const x=(await e.analysis.readWave({series:"source",start:0,frames})).data.channels;
      const h=(await e.analysis.readWave({series:"reconstructed-ir",start:0,frames})).data.channels;
      const y=(await e.analysis.readWave({series:"wet",start,frames})).data.channels;
      let error=0,peak=0;
      for(let c=0;c<y.length;c++)for(let n=0;n<frames;n++){
        let expected=0;for(let k=0;k<=n;k++)expected+=x[Math.min(c,x.length-1)][k]*h[Math.min(c,h.length-1)][n-k];
        error=Math.max(error,Math.abs(y[c][n]-expected));peak=Math.max(peak,Math.abs(expected));
      }
      return {error,peak,basis:m.basis,offlineConvolvers};
    });
    assert.equal(bandReference.basis,"material-reference");assert.ok(bandReference.offlineConvolvers>beforeBand);
    assert.ok(bandReference.error<=1e-6*Math.max(1,bandReference.peak),JSON.stringify(bandReference));
    assert.equal(await page.evaluate(async()=>(await e.reverb.setStrategy("normal")).status),"accepted");
    await page.select("[data-ir]","dense");
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.kind==="dense");
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    assert.equal(await page.evaluate(()=>e.getState().applied.materials.strategy),"normal");
    await page.waitForFunction(()=>!document.querySelector("[data-source-controls]").hidden);
    const set=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    const seekSeconds=async value=>{
      await page.click("[data-common-position]");await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");await page.keyboard.type(String(value));await page.keyboard.press("Enter");
    };
    await seekSeconds(.2);
    await page.waitForFunction(()=>e.getState().transport.source.frame===9600);
    await page.click('[data-action="source-start-here"]');
    await page.waitForFunction(()=>e.getState().transport.source.start===9600);
    await seekSeconds(.7);
    await page.waitForFunction(()=>e.getState().transport.source.frame===33600);
    await page.click('[data-action="source-end-here"]');
    await page.waitForFunction(()=>e.getState().transport.source.end===33600);
    assert.equal(await page.evaluate(()=>e.getState().transport.excitation.diverged),false,"non-repeating range edits must not alter normal source history");
    await page.select("[data-source-boundary]","repeat");
    await page.waitForFunction(()=>e.getState().transport.source.boundary==="repeat");
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running);
    const count=await page.evaluate(()=>convolvers);
    await set("[data-source-speed]",.5);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===.5&&e.getState().transport.running,{timeout:30000});
    await page.waitForFunction(()=>{
      const r=e.analysis.readBranches({spectrum:true});
      if(r.status!=="accepted")return false;
      const s=r.data.dry.spectrum;
      return s&&s.db[Math.round(440/s.binHz)]>s.db[Math.round(220/s.binHz)]+10&&r.data.wet.levels.some(c=>c.rms>.0001);
    },{timeout:30000});
    assert.equal(await page.evaluate(()=>convolvers),count,"source speed edit must not rebuild the current convolution graph");
    await set("[data-source-speed]",-.5);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===-.5&&e.getState().transport.running);
    await page.waitForFunction(()=>{const r=e.analysis.readBranches({spectrum:true});if(r.status!=="accepted")return false;const s=r.data.dry.spectrum;return s&&s.db[Math.round(440/s.binHz)]>s.db[Math.round(220/s.binHz)]+10&&r.data.wet.levels.some(c=>c.rms>.0001);},{timeout:30000});
    await set("[data-source-speed]",0);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===0);
    const fixed=await page.evaluate(()=>e.getState().transport.source.frame);
    await page.evaluate(()=>new Promise(r=>setTimeout(r,150)));
    assert.equal(await page.evaluate(()=>e.getState().transport.source.frame),fixed);
    await page.waitForFunction(()=>{const r=e.analysis.readOutput();return r.status==="accepted"&&r.data.levels.some(c=>c.rms>.001);});
    await page.select("[data-source-boundary]","pingpong");
    await page.waitForFunction(()=>e.getState().transport.source.boundary==="pingpong");
    await set("[data-source-speed]",1);
    await page.waitForFunction(()=>e.getState().transport.source.speed===1&&e.getState().transport.source.returning,{timeout:30000});
    assert.equal(await page.evaluate(()=>convolvers),count);
    assert.equal(await page.evaluate(()=>e.getState().transport.excitation.diverged),true);
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!e.getState().transport.running);
    await page.click('[data-action="play"]');await page.waitForFunction(()=>e.getState().transport.running&&e.getState().transport.source.boundary==="pingpong");
    await page.click('[data-action="stop"]');await page.waitForFunction(()=>!e.getState().transport.running&&e.getState().transport.source.frame===9600);
    assert.equal(await page.evaluate(()=>e.getState().applied.materials.strategy),"normal");
    // IR replacement must not discard compatible source-axis settings.
    await page.select("[data-ir]","delay");
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.kind==="delay",{timeout:30000});
    const retained=await page.evaluate(()=>e.getState().transport.source);
    assert.equal(retained.boundary,"pingpong");assert.equal(retained.start,9600);assert.equal(retained.end,33600);
    await page.click('[data-action="save-a"]');
    await set("[data-source-speed]",0);
    await page.waitForFunction(()=>e.getState().transport.source.speed===0);
    await page.click('[data-action="recall-a"]');
    await page.waitForFunction(()=>e.getState().transport.source.speed===1&&e.getState().transport.source.boundary==="pingpong",{timeout:30000});
    // An unsupported comparison route must not own or erase source settings.
    await set("[data-source-speed]",-.5);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===-.5);
    const parked=await page.evaluate(()=>e.getState().transport.source);
    assert.equal(await page.evaluate(async()=>(await e.reverb.setStrategy("reverse")).status),"accepted");
    assert.equal(await page.evaluate(()=>e.getState().transport.source),null);
    await seekSeconds(.55);
    assert.equal(await page.evaluate(async()=>(await e.reverb.setStrategy("normal")).status),"accepted");
    const restored=await page.evaluate(()=>e.getState().transport.source);
    for(const key of ["speed","start","end","boundary"])assert.equal(restored[key],parked[key],key);
    assert.equal(restored.frame,26400,"moving source must return at the current passage");
    await set("[data-source-speed]",0);
    await page.waitForFunction(()=>e.getState().transport.source.speed===0);
    const fixedAnchor=await page.evaluate(()=>e.getState().transport.source.frame);
    assert.equal(await page.evaluate(async()=>(await e.reverb.setStrategy("reverse")).status),"accepted");
    await seekSeconds(.3);
    assert.equal(await page.evaluate(async()=>(await e.reverb.setStrategy("normal")).status),"accepted");
    assert.equal(await page.evaluate(()=>e.getState().transport.source.frame),fixedAnchor,"frozen source must retain its fixed anchor");
    // Use the same actual ATF detail-canvas motion as the Wet acceptance.
    await set("[data-source-speed]",1);
    await page.waitForFunction(()=>e.getState().transport.source.speed===1);
    await seekSeconds(.45);
    await page.$eval("[data-source-detail]",el=>el.open=true);
    await page.waitForFunction(()=>Number(document.querySelector("[data-source-wave] [data-detail]").dataset.spanFrames)>0);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.capabilities().liveSourceScrub);
    const detail=await page.$("[data-source-wave] [data-detail]");
    await detail.evaluate(el=>el.scrollIntoView({block:"center"}));
    const box=await detail.boundingBox(),y=box.y+box.height*.55;
    const beforeDrag=await page.evaluate(()=>({revision:e.getState().applied.revision,convolvers}));
    await page.mouse.move(box.x+box.width*.55,y);await page.mouse.down();
    assert.equal(await page.$eval("[data-source-wave] .detail-wave",el=>el.dataset.interaction),"pan");
    await page.mouse.move(box.x+box.width*.40,y,{steps:6});
    await page.waitForFunction(()=>e.getState().transport.source?.gestureSpeed!==null,{timeout:10000});
    await page.waitForFunction(()=>{const r=e.analysis.readBranches({spectrum:true});if(r.status!=="accepted")return false;const s=r.data.dry.spectrum;return s&&s.db[Math.round(440/s.binHz)]>s.db[Math.round(220/s.binHz)]+10;},{timeout:10000});
    await page.mouse.up();
    await page.waitForFunction(()=>e.getState().transport.source?.gestureSpeed===null,{timeout:10000});
    const afterDrag=await page.evaluate(()=>({revision:e.getState().applied.revision,convolvers,source:e.getState().transport.source}));
    assert.equal(afterDrag.revision,beforeDrag.revision);assert.equal(afterDrag.convolvers,beforeDrag.convolvers);
    assert.equal(afterDrag.source.speed,1);assert.equal(afterDrag.source.boundary,"pingpong");
    assert.equal(afterDrag.source.start,9600);assert.equal(afterDrag.source.end,33600);
    // Cancel a temporary gesture through the regular transport path.
    const cancelled=await page.evaluate(async()=>{
      const m=e.analysis.describe("source"),base={gesture:1000,frame:21000,sampleRate:m.sampleRate,seriesRevision:m.seriesRevision,speed:-.5};
      const first=await e.transport.scrubSource({...base,phase:"move"});
      const count=worklets;
      const next=await e.transport.scrubSource({...base,frame:22000,phase:"move"});
      const reused=worklets===count;
      const held=await e.transport.scrubSource({...base,phase:"hold"});
      const temporary=e.getState().transport.source.gestureSpeed;
      const stop=await e.transport.pause();
      return {first:first.status,next:next.status,reused,held:held.status,temporary,stop:stop.status,state:e.getState().transport};
    });
    assert.equal(cancelled.first,"accepted");assert.equal(cancelled.next,"accepted");assert.equal(cancelled.reused,true,"pointer movement must reuse the mapped PV bridge");assert.equal(cancelled.held,"accepted");assert.equal(cancelled.temporary,0);
    assert.equal(cancelled.stop,"accepted");assert.equal(cancelled.state.source.gestureSpeed,null);assert.equal(cancelled.state.source.speed,1);
    // A stationary overview tap remains seek-only; a true drag starts
    // audition from pause and uses the same signed temporary ATF speed.
    const overview=await page.$("[data-source-wave] [data-overview]");
    await overview.evaluate(el=>el.scrollIntoView({block:"center"}));
    const o=await overview.boundingBox(),oy=o.y+o.height*.5;
    await page.mouse.click(o.x+o.width*.16,oy);
    await page.waitForFunction(()=>!e.getState().transport.running&&Math.abs(e.getState().transport.source.frame-15360)<300);
    await page.mouse.move(o.x+o.width*.16,oy);await page.mouse.down();
    await page.mouse.move(o.x+o.width*.29,oy,{steps:6});
    await page.waitForFunction(()=>e.getState().transport.running&&e.getState().transport.source.gestureSpeed!==null,{timeout:10000});
    await page.mouse.move(o.x+o.width*.15,oy,{steps:6});
    await page.waitForFunction(()=>e.getState().transport.source.gestureSpeed<0,{timeout:10000});
    await page.waitForFunction(()=>e.getState().transport.source.gestureSpeed===0,{timeout:10000});
    await page.mouse.up();
    await page.waitForFunction(()=>e.getState().transport.source.gestureSpeed===null,{timeout:10000});
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!e.getState().transport.running);
    // Independent Wet pair uses the very same source gesture API.
    assert.equal(await page.evaluate(async()=>(await e.reverb.setTarget("wet")).status),"accepted");
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.capabilities().liveSourceScrub&&e.capabilities().liveWetScrub);
    const pair=await page.evaluate(async()=>{
      const m=e.analysis.describe("source"),input={gesture:1001,frame:24000,sampleRate:m.sampleRate,seriesRevision:m.seriesRevision,speed:-.5};
      const before=e.getState().transport.wet.frame;
      const a=await e.transport.scrubSource({...input,phase:"move"});
      const b=await e.transport.scrubSource({...input,phase:"hold"});
      await new Promise(r=>setTimeout(r,150));
      const during=e.getState().transport;
      const c=await e.transport.scrubSource({...input,phase:"cancel"});
      return {before,during,after:e.getState().transport,a:a.status,b:b.status,c:c.status};
    });
    assert.deepEqual([pair.a,pair.b,pair.c],["accepted","accepted","accepted"]);
    assert.equal(pair.during.source.gestureSpeed,0);
    assert.ok(pair.during.wet.frame>pair.before,"independent Wet clock must advance while Source is held");
    assert.equal(pair.after.source.gestureSpeed,null);
    assert.equal(pair.after.source.speed,1);assert.equal(pair.after.source.boundary,"pingpong");
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    await page.select("[data-source]","saw");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="saw");
    assert.equal(await page.evaluate(()=>e.getState().transport.source.boundary),"zero");
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
