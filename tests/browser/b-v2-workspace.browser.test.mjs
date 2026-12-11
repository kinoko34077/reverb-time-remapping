import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {resolve} from "node:path";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";
test("v2 real B entry uses engine state, actual source and IR waves, compact viewport",async()=>{
  const port=18790,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    const requests=[];page.on("request",r=>requests.push(new URL(r.url()).pathname));
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{
      const {engine,dispose}=await import("/app-b/main.mjs");window.fixtureEngine=engine;window.fixtureDispose=dispose;
    });
    assert.ok(await page.$(".rtr-workspace"));
    assert.equal(await page.$("#audition"),null,"old controller DOM is not required");
    await page.click('[data-action="play"]');await page.waitForFunction(()=>fixtureEngine.getState().transport.running,{timeout:30000});
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!fixtureEngine.getState().transport.running);
    await page.waitForFunction(()=>Number(document.querySelector("[data-source-wave] [data-overview]").dataset.ready)>0&&Number(document.querySelector("[data-ir-wave] [data-overview]").dataset.ready)>0);
    assert.equal(await page.$('[data-action="window"]'),null);
    await page.click('[data-action="reverse"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="reverse",{timeout:30000});
    assert.ok(await page.evaluate(()=>fixtureEngine.getState().applied.timeline.start<0));
    assert.equal(await page.$eval("[data-rate]",el=>el.valueAsNumber),-1);
    await page.click('[data-action="forward"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="normal",{timeout:30000});
    await page.$eval("[data-end]",e=>{e.value=".1";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="ir-window",{timeout:30000});
    const range=await page.evaluate(()=>fixtureEngine.getState().applied.irRange);
    assert.ok(range.end>range.start);
    // Transfer the actual endpoint gesture guarantee to the new B. Draft
    // movement must not prepare audio, and one release commits the range.
    const detail=await page.$("[data-ir-wave] [data-detail]");
    await detail.evaluate(e=>e.scrollIntoView({block:"center"}));
    await page.waitForFunction(()=>!document.querySelector("[data-ir-wave] [data-edge-b]").hidden);
    const box=await detail.boundingBox(),badge=await page.$eval("[data-ir-wave] [data-edge-b]",e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,text:e.textContent};});
    assert.equal(badge.text,"B");const edge=badge.x;
    const revision=await page.evaluate(()=>fixtureEngine.getState().applied.revision);
    await page.mouse.move(edge,badge.y);await page.mouse.down();
    assert.equal(await page.$eval("[data-ir-wave] .detail-wave",e=>e.dataset.interaction),"b");
    await page.mouse.move(Math.min(box.x+box.width-10,edge+24),badge.y,{steps:4});
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.revision),revision);
    await page.mouse.up();
    await page.waitForFunction(end=>fixtureEngine.getState().applied.irRange.end>end,{timeout:30000},range.end);
    const editedRange=await page.evaluate(()=>fixtureEngine.getState().applied.irRange);
    assert.equal(editedRange.start,range.start);
    const handle=await page.waitForSelector("[data-range-move]:not([hidden])",{visible:true});
    await handle.evaluate(e=>e.scrollIntoView({block:"center"}));
    const rect=await handle.boundingBox();
    assert.ok(rect);
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
    await page.mouse.down();await page.mouse.move(rect.x+rect.width/2+35,rect.y+rect.height/2,{steps:5});await page.mouse.up();
    await page.waitForFunction(start=>fixtureEngine.getState().applied.irRange.start>start,{timeout:30000},editedRange.start);
    const moved=await page.evaluate(()=>fixtureEngine.getState().applied.irRange);
    assert.equal(moved.end-moved.start,editedRange.end-editedRange.start);
    // Same range and signed placement must give the same PCM independent of
    // edit order. Compare the actual prepared Wet with an independent sum.
    const reversedRangePCM=()=>page.evaluate(async()=>{
      const e=fixtureEngine,a=e.getState().applied,r=a.irRange,t=a.timeline,k=r.end-r.start;
      const d=Math.round(a.materials.placement.frames/a.materials.placement.sampleRate*t.sampleRate);
      const n=d-Math.floor(k/2),frames=64;
      const [x,h,y]=await Promise.all([
        e.analysis.readWave({series:"source",start:0,frames:k}),
        e.analysis.readWave({series:"ir",start:r.start,frames:k}),
        e.analysis.readWave({series:"wet",start:n-t.start,frames})
      ]);
      if([x,h,y].some(v=>v.status!=="accepted"))throw Error("reverse PCM unavailable");
      let error=0,peak=0;
      for(let c=0;c<y.data.channels.length;c++)for(let j=0;j<frames;j++){
        let expected=0;
        const xc=x.data.channels[Math.min(c,x.data.channels.length-1)],hc=h.data.channels[Math.min(c,h.data.channels.length-1)];
        for(let q=0;q<k;q++){const age=q+d-(n+j);if(age>=0&&age<k)expected+=xc[q]*hc[age];}
        peak=Math.max(peak,Math.abs(expected));error=Math.max(error,Math.abs(y.data.channels[c][j]-expected));
      }
      return {range:r,error,peak,pcm:y.data.channels.map(c=>Array.from(c))};
    });
    await page.click('[data-action="reverse"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="reverse",{timeout:30000});
    const rangeThenReverse=await reversedRangePCM();
    assert.deepEqual(rangeThenReverse.range,moved);
    assert.ok(rangeThenReverse.peak>1e-7&&rangeThenReverse.error<=1e-6*Math.max(1,rangeThenReverse.peak),JSON.stringify(rangeThenReverse));
    await page.click('[data-action="full-range"]');
    await page.waitForFunction(()=>{const a=fixtureEngine.getState().applied;return a.materials.strategy==="reverse"&&a.irRange.start===0&&a.irRange.end===a.ir.frames;},{timeout:30000});
    for(const edge of ["start","end"]){
      await page.$eval("[data-"+edge+"]",(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},moved[edge]/moved.sampleRate);
      await page.waitForFunction((edge,frame)=>fixtureEngine.getState().applied.irRange[edge]===frame,{timeout:30000},edge,moved[edge]);
    }
    const reverseThenRange=await reversedRangePCM();
    assert.deepEqual(reverseThenRange.range,moved);
    assert.ok(reverseThenRange.error<=1e-6*Math.max(1,reverseThenRange.peak));
    assert.deepEqual(reverseThenRange.pcm,rangeThenReverse.pcm);
    for(const ms of [-7,7,0]){
      await page.$eval("[data-placement]",(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},ms);
      await page.waitForFunction(v=>{const p=fixtureEngine.getState().applied.materials.placement;return Math.abs(p.frames/p.sampleRate-v/1000)<1e-9;},{timeout:30000},ms);
      const shifted=await reversedRangePCM();
      assert.deepEqual(shifted.range,moved);
      assert.ok(shifted.error<=1e-6*Math.max(1,shifted.peak),JSON.stringify({ms,error:shifted.error,peak:shifted.peak}));
    }
    await page.click('[data-action="forward"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="ir-window",{timeout:30000});
    assert.deepEqual(await page.evaluate(()=>fixtureEngine.getState().applied.irRange),moved);
    await page.$eval("[data-wet]",e=>{e.value="70";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.mix.wet===.7,{timeout:30000});
    // Source detail is a view of the same source, not another transport.
    await page.$eval("[data-source-detail]",e=>e.open=true);
    await page.waitForFunction(()=>Number(document.querySelector("[data-source-wave] [data-detail]").dataset.spanFrames)>0);
    await page.click('[data-action="source-view"]');
    const sourceBefore=await page.evaluate(()=>fixtureEngine.getState().transport.position.frame);
    await page.$eval("[data-source-wave] [data-overview]",e=>e.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true})));
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().transport.position.frame),sourceBefore);
    await page.click('[data-action="source-view"]');
    assert.equal(await page.$eval('[data-action="source-view"]',e=>e.getAttribute("aria-pressed")),"false");
    // The comparison interval includes the negative-time reverse branch.
    // Source time 0 is NOT necessarily comparison frame 0.
    const sourceZero=await page.evaluate(()=>-fixtureEngine.getState().applied.timeline.start);
    assert.ok(sourceZero>0,"fixture must exercise distinct signed coordinates");
    await page.$eval("[data-source-wave] [data-overview]",e=>e.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true})));
    await page.waitForFunction(expected=>fixtureEngine.getState().transport.position.frame===expected,{timeout:5000},sourceZero);
    assert.equal(await page.$eval("[data-source-wave] [data-overview]",e=>e.getAttribute("aria-valuenow")),"0");
    await page.$eval("[data-source-detail]",e=>e.open=false);
    // Use a short real kernel to verify finite IR time rendering, not a
    // simulated rate flag or the unrelated contribution-age Freeze.
    await page.$eval("[data-ir-duration]",e=>{e.value=".08";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.ir.frames===3840,{timeout:30000});
    await page.$eval("[data-rate]",e=>{e.value=".5";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.spectral?.speed===.5,{timeout:30000});
    const spectral=await page.evaluate(()=>({applied:fixtureEngine.getState().applied.spectral,ir:fixtureEngine.analysis.describe("reconstructed-ir")}));
    assert.equal(spectral.applied.outputFrames,spectral.ir.frames);assert.equal(spectral.applied.outputFrames,7680);
    // IR range bounds the actual finite reference trajectory, even when
    // repetition is disabled. It is not the STFT analysis window.
    for(const [edge,seconds,frame] of [["start",.02,960],["end",.06,2880]]){
      await page.$eval("[data-"+edge+"]",(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},seconds);
      await page.waitForFunction((edge,frame)=>fixtureEngine.getState().applied.irRange[edge]===frame,{timeout:30000},edge,frame);
    }
    await page.waitForFunction(()=>fixtureEngine.getState().applied.spectral.outputFrames===3840,{timeout:30000});
    const selected=await page.evaluate(()=>fixtureEngine.getState().applied.spectral);
    assert.equal(selected.startFrame,960);assert.equal(selected.renderedFrames,3840);assert.equal(selected.endFrame,2880);
    await page.$eval("[data-rate]",el=>{el.value="1";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.spectral?.speed===1,{timeout:30000});
    const selectedPCM=await page.evaluate(async()=>{
      const e=fixtureEngine,a=e.getState().applied,range=a.irRange,frames=range.end-range.start;
      const [h,k]=await Promise.all([e.analysis.readWave({series:"ir",start:range.start,frames}),
        e.analysis.readWave({series:"reconstructed-ir",start:0,frames})]);
      if(h.status!=="accepted"||k.status!=="accepted")throw Error("selected kernel PCM unavailable");
      return {length:a.spectral.outputFrames,match:h.data.channels.every((c,i)=>c.every((v,j)=>v===k.data.channels[i][j]))};
    });
    assert.deepEqual(selectedPCM,{length:1920,match:true});
    await page.$eval("[data-reference]",el=>{el.value=".02";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.materials.spectral.reference===960,{timeout:30000});
    await page.$eval("[data-rate]",el=>{el.value="-.5";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.spectral?.speed===-.5,{timeout:30000});
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.spectral.outputFrames),1);
    await page.click('[data-action="full-range"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied.irRange.start===0&&fixtureEngine.getState().applied.irRange.end===3840,{timeout:30000});
    await page.$eval("[data-reference]",el=>{el.value="0";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.materials.spectral.reference===0,{timeout:30000});
    await page.$eval("[data-rate]",el=>{el.value=".5";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.spectral?.speed===.5&&fixtureEngine.getState().applied.spectral.outputFrames===7680,{timeout:30000});

    // Shared digit wheel is a draft; cancel does not change audio settings.
    await page.click('[data-digit-for="rate"]');
    await page.waitForFunction(()=>!document.querySelector("#vr-wheel-overlay").hidden);
    await page.$eval('[data-wheel-place="-1"]',e=>e.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})));
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.spectral.speed),.5);
    await page.click("#vr-wheel-overlay .vr-wheel-header [data-wheel-cancel]");
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.spectral.speed),.5);
    await page.click('[data-digit-for="rate"]');
    await page.waitForFunction(()=>!document.querySelector("#vr-wheel-overlay").hidden);
    await page.$eval('[data-wheel-place="-1"]',e=>e.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})));
    await page.click("[data-wheel-done]");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.spectral?.speed===.6,{timeout:30000});
    await page.$eval("[data-rate]",e=>{e.value=".5";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.spectral?.speed===.5,{timeout:30000});
    await page.$eval(".comparison-wave",e=>e.open=true);
    await page.select("[data-comparison-series]","reconstructed-ir");
    await page.waitForFunction(()=>Number(document.querySelector("[data-comparison-wave] [data-overview]").dataset.ready)>0);
    assert.match(await page.$eval("[data-comparison-basis]",e=>e.textContent),/準備済み素材/);
    await page.$eval(".comparison-wave",e=>e.open=false);
    await page.click('[data-action="freeze"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.spectral?.speed===0,{timeout:30000});
    await page.click('[data-action="freeze"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.spectral?.speed===.5,{timeout:30000});
    // Reference selection is an actual finite IR operation; view-only movement
    // and zoom must not change the applied revision or reference.
    const prior=await page.evaluate(()=>({revision:fixtureEngine.getState().applied.revision,ref:fixtureEngine.getState().applied.spectral.startFrame,series:fixtureEngine.analysis.describe("ir").seriesRevision}));
    await page.click('[data-action="viewport"]');
    await page.$eval("[data-ir-wave] [data-overview]",e=>{e.focus();e.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));});
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.revision),prior.revision);
    await page.click('[data-action="viewport"]');
    await page.$eval("[data-ir-wave] [data-overview]",e=>{e.focus();e.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}));e.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.spectral.startFrame>0,{timeout:30000});
    assert.equal(await page.evaluate(()=>fixtureEngine.analysis.describe("ir").seriesRevision),prior.series);
    // An original IR reference is not a coordinate in the reconstructed kernel.
    await page.$eval(".comparison-wave",e=>e.open=true);
    await page.select("[data-comparison-series]","reconstructed-ir");
    await page.waitForFunction(()=>Number(document.querySelector("[data-comparison-wave] [data-overview]").dataset.ready)>0);
    assert.equal(await page.$eval("[data-comparison-wave] [data-position]",el=>el.hidden),true);
    assert.equal(await page.$eval("[data-comparison-wave] [data-detail-position]",el=>el.hidden&&!Object.hasOwn(el.dataset,"frame")),true);
    assert.equal(await page.$eval('[data-action="comparison-here"]',el=>el.disabled),true);
    await page.$eval(".comparison-wave",e=>e.open=false);
    await page.$eval(".spectrogram",e=>e.open=true);
    await page.select("[data-spectrogram-series]","reconstructed-ir");
    await page.waitForFunction(()=>document.querySelector("[data-spectrogram]").dataset.analysis==="ready",{timeout:30000});
    await page.$eval("[data-spectrogram]",e=>{e.focus();e.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));});
    const measured=await page.evaluate(async()=>{
      const d=document.querySelector("[data-spectrogram]").dataset,frame=Number(d.measureFrame),hz=Number(d.measureHz);
      const r=await fixtureEngine.analysis.readSpectrum({series:"reconstructed-ir",centerFrame:frame});
      return {frame,hz,time:Number(d.measureTime),db:Number(d.measureDb),expected:r.data.db[Math.round(hz/r.data.binHz)],rate:r.data.sampleRate};
    });
    assert.ok(Number.isFinite(measured.hz)&&measured.hz>0);assert.equal(measured.db,measured.expected);assert.equal(measured.time,measured.frame/measured.rate);
    // Existing measurement remains independent. The original requirement
    // also allows direct time edits on the same actual spectrogram.
    await page.select("[data-spectrogram-series]","ir");
    await page.waitForFunction(()=>document.querySelector("[data-spectrogram]").dataset.appliedFrame===document.querySelector("[data-ir-wave] [data-detail-position]").dataset.frame);
    await page.select("[data-spectrogram-operation]","position");
    const sg=await page.$("[data-spectrogram]");
    await sg.evaluate(el=>el.scrollIntoView({block:"center"}));
    const sgBox=await sg.boundingBox(),left=sgBox.x+36,width=sgBox.width-44,y=sgBox.y+50;
    const windowAt=()=>page.$eval("[data-spectrogram]",el=>({start:Number(el.dataset.windowStart),end:Number(el.dataset.windowEnd)}));
    const firstWindow=await windowAt();
    assert.ok(firstWindow.end>firstWindow.start);
    const expectedRef=firstWindow.start+Math.floor(.25*(firstWindow.end-firstWindow.start));
    await page.mouse.click(left+width*.25,y);
    await page.waitForFunction(expected=>Math.abs(fixtureEngine.getState().applied.spectral.startFrame-expected)<40,{timeout:30000},expectedRef);
    await page.select("[data-spectrogram-operation]","range");
    const rangeWindow=await windowAt();
    const expectedStart=rangeWindow.start+Math.floor(.2*(rangeWindow.end-rangeWindow.start));
    const expectedEnd=rangeWindow.start+Math.floor(.6*(rangeWindow.end-rangeWindow.start))+1;
    await page.mouse.move(left+width*.2,y);await page.mouse.down();
    await page.mouse.move(left+width*.6,y,{steps:4});await page.mouse.up();
    await page.waitForFunction((a,b)=>{const r=fixtureEngine.getState().applied.irRange;return Math.abs(r.start-a)<40&&Math.abs(r.end-b)<40;},{timeout:30000},expectedStart,expectedEnd);
    await page.select("[data-spectrogram-series]","reconstructed-ir");
    assert.equal(await page.$eval("[data-spectrogram-operation]",el=>el.value),"measure");
    assert.equal(await page.$eval('[data-spectrogram-operation] [value="position"]',el=>el.disabled),true);
    await page.$eval(".spectrogram",e=>e.open=false);
    const before=await page.evaluate(()=>fixtureEngine.getState().applied.revision);
    await page.click('[data-action="detail"]');assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.revision),before);
    // The same reverb controls operate constructed Wet, independently
    // of the source transport. No finite IR rerender or T3 claim.
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.source.kind==="sine",{timeout:30000});
    await page.$eval("[data-source-duration]",e=>{e.value="3";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.source.frames===144000,{timeout:30000});
    await page.$eval("[data-source-frequency]",e=>{e.value="440";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.materials.source.params.frequency===440,{timeout:30000});
    const material=await page.evaluate(()=>fixtureEngine.materials.describeParameters("source"));
    assert.equal(material.seconds.value,3);assert.equal(material.frequency.value,440);
    await page.select("[data-reverb-target]","wet");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="wet-spectral",{timeout:30000});
    await page.waitForFunction(()=>document.querySelector("[data-ir-wave] [data-overview]").getAttribute("aria-label")==="合成済みWet全体波形");
    await page.waitForFunction(()=>Number(document.querySelector("[data-ir-wave] [data-overview]").dataset.ready)>0);
    assert.equal(await page.$eval("[data-ir-wave] [data-overview-actions]",el=>el.hidden),true,"finite prepared Wet still builds its overview automatically");
    await page.$eval(".spectrogram",el=>el.open=true);
    await page.select("[data-spectrogram-series]","wet");
    await page.waitForFunction(()=>Number(document.querySelector("[data-spectrogram]").dataset.rangeEnd)===fixtureEngine.getState().transport.wet.rangeEndFrame);
    await page.select("[data-spectrogram-series]","ir");
    await page.waitForFunction(()=>!Object.hasOwn(document.querySelector("[data-spectrogram]").dataset,"rangeEnd"));
    assert.equal(await page.$eval("[data-spectrogram]",el=>Object.hasOwn(el.dataset,"appliedFrame")),false);
    await page.$eval(".spectrogram",el=>el.open=false);
    await page.$eval("[data-reference]",e=>{e.value=".3";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>Math.abs(fixtureEngine.getState().transport.wet?.frame-14400)<2);
    await page.click('[data-action="freeze"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.wet?.speed===0);
    await page.select("[data-solo]","wet");
    await page.waitForFunction(()=>fixtureEngine.getState().applied.mix.solo==="wet");
    await page.click('[data-action="save-a"]');
    await page.waitForFunction(()=>fixtureEngine.compare.describe("A")?.wet?.speed===0);
    const held=await page.evaluate(()=>({frame:fixtureEngine.getState().transport.wet.frame,source:fixtureEngine.getState().transport.position.frame}));
    await page.click('[data-action="play"]');
    await page.waitForFunction(p=>fixtureEngine.getState().transport.position.frame>p+3000,{},held.source);
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().transport.wet.frame),held.frame);
    // Actual detail-canvas scrub: temporary speed must reach the existing
    // audio route before release, without a preparation or Dry clock reset.
    const wetDetail=await page.$("[data-ir-wave] [data-detail]");
    await wetDetail.evaluate(e=>e.scrollIntoView({block:"center"}));
    const wetBox=await wetDetail.boundingBox();
    const wetDrag=await page.evaluate(()=>{
      const s=fixtureEngine.getState();return {revision:s.applied.revision,source:s.transport.position.frame,wet:s.transport.wet.frame};
    });
    await page.mouse.move(wetBox.x+wetBox.width*.55,wetBox.y+wetBox.height*.55);await page.mouse.down();
    assert.equal(await page.$eval("[data-ir-wave] .detail-wave",e=>e.dataset.interaction),"pan");
    await page.mouse.move(wetBox.x+wetBox.width*.40,wetBox.y+wetBox.height*.55,{steps:6});
    await page.waitForFunction(p=>{const s=fixtureEngine.getState();return s.transport.wet.gestureSpeed!==null&&s.transport.wet.frame!==p.wet&&s.transport.position.frame>p.source;},{timeout:5000},wetDrag);
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.revision),wetDrag.revision);
    await page.mouse.up();
    await page.waitForFunction(()=>fixtureEngine.getState().transport.wet.gestureSpeed===null,{timeout:6000});
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().transport.wet.speed),0);
    // Restore the comparison anchor for the remaining independent assertions.
    await page.$eval("[data-reference]",e=>{e.value=".3";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>Math.abs(fixtureEngine.getState().transport.wet.frame-14400)<2);
    await page.waitForFunction(()=>{
      const r=fixtureEngine.analysis.readOutput({spectrum:true});
      return r.status==="accepted"&&r.data.levels.some(c=>c.rms>.001);
    });
    const actual=await page.evaluate(()=>{
      const r=fixtureEngine.analysis.readOutput({spectrum:true}),s=r.data.spectrum;
      const bin=hz=>s.db[Math.round(hz/s.binHz)];
      return {basis:r.data.basis,levels:r.data.levels,aggregation:s.aggregation,carrier:bin(440),octave:bin(880),frames:r.data.frames};
    });
    assert.equal(actual.basis,"post-protection-webaudio");assert.equal(actual.aggregation,"channel-max");
    assert.equal(actual.levels.length,2);assert.equal(actual.frames,2048);
    assert.ok(actual.levels.every(c=>c.peak<=.901),JSON.stringify(actual));
    assert.ok(Number.isFinite(actual.carrier)&&actual.carrier>actual.octave+5,JSON.stringify(actual));
    await page.$eval(".analysis",e=>e.open=true);
    await page.select("[data-analysis-target]","output");
    await page.waitForFunction(()=>document.querySelector("[data-analysis-basis]").textContent.includes("保護後WebAudio出力")&&document.querySelector("[data-output-level]").textContent.includes("dBFS"));
    await page.select("[data-analysis-target]","branches");
    await page.waitForFunction(()=>document.querySelector("[data-analysis-basis]").textContent.includes("実Dry/Wet分岐")&&fixtureEngine.analysis.readBranches().status==="accepted");
    const liveBranches=await page.evaluate(()=>fixtureEngine.analysis.readBranches().data);
    assert.equal(liveBranches.basis,"post-branch-mix-pre-master-webaudio");
    assert.ok(liveBranches.dry.levels.every(c=>c.rms<.002)&&liveBranches.wet.levels.some(c=>c.rms>.001),JSON.stringify(liveBranches));
    await page.$eval(".analysis",e=>e.open=false);
    await page.waitForFunction(()=>fixtureEngine.analysis.readBranches().status==="pending");
    await page.evaluate(()=>fixtureEngine.analysis.releaseBranches());
    await page.$eval("[data-wet]",e=>{e.value="61";e.dispatchEvent(new Event("input"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.mix.wet===.61);
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().transport.wet.frame),held.frame);
    await page.$eval("[data-rate]",e=>{e.value="-.5";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(p=>fixtureEngine.getState().transport.wet?.speed===-.5&&fixtureEngine.getState().transport.wet.frame<p-512,{},held.frame);
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!fixtureEngine.getState().transport.running);
    await page.click('[data-action="recall-a"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.wet?.speed===0&&fixtureEngine.getState().applied.mix.wet===.7,{timeout:30000});
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().transport.wet.frame),held.frame);
    // Switching the actual B target must not discard the inactive Wet axis.
    const beforeTarget=await page.evaluate(()=>{const w=fixtureEngine.getState().transport.wet;return {frame:w.frame,speed:w.speed,start:w.rangeStartFrame,end:w.rangeEndFrame,repeat:w.repeat,loopStyle:w.loopStyle,lastNonzero:w.lastNonzero};});
    await page.select("[data-reverb-target]","ir");
    await page.waitForFunction(()=>{const s=fixtureEngine.getState();return !s.transport.wet&&!s.pending.length;},{timeout:30000});
    await page.select("[data-reverb-target]","wet");
    await page.waitForFunction(()=>{const s=fixtureEngine.getState();return s.transport.wet&&!s.pending.length;},{timeout:30000});
    const afterTarget=await page.evaluate(()=>{const w=fixtureEngine.getState().transport.wet;return {frame:w.frame,speed:w.speed,start:w.rangeStartFrame,end:w.rangeEndFrame,repeat:w.repeat,loopStyle:w.loopStyle,lastNonzero:w.lastNonzero};});
    assert.deepEqual(afterTarget,beforeTarget);
    // Source speed and repeat are independent of constructed Wet time.
    await page.select("[data-solo]","dry");
    await page.waitForFunction(()=>fixtureEngine.getState().applied.mix.solo==="dry");
    await page.waitForFunction(()=>!document.querySelector("[data-source-controls]").hidden);
    const sourcePitchBefore=await page.evaluate(()=>({revision:fixtureEngine.analysis.describe("wet").seriesRevision,wet:fixtureEngine.getState().transport.wet.frame}));
    await page.$eval("[data-source-start]",e=>{e.value=".2";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().transport.source.start===9600);
    await page.$eval("[data-source-end]",e=>{e.value=".4";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().transport.source.end===19200);
    await page.select("[data-source-boundary]","repeat");
    await page.waitForFunction(()=>fixtureEngine.getState().transport.source.boundary==="repeat");
    await page.$eval("[data-source-speed]",e=>{e.value=".5";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().transport.source.speed===.5);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>{const s=fixtureEngine.getState().transport;return s.running&&s.source.frame>=9600&&s.source.frame<19200;});
    await page.evaluate(()=>new Promise(r=>setTimeout(r,120)));
    const sourcePitch=await page.evaluate(()=>{
      const r=fixtureEngine.analysis.readOutput({spectrum:true}),d=r.data?.spectrum,s=fixtureEngine.getState().transport;
      return {carrier:d?.db[Math.round(440/d.binHz)],octave:d?.db[Math.round(220/d.binHz)],rms:r.data?.levels,source:s.source,wet:s.wet.frame,revision:fixtureEngine.analysis.describe("wet").seriesRevision};
    });
    assert.ok(sourcePitch.carrier>sourcePitch.octave+10&&sourcePitch.rms.some(c=>c.rms>.01),JSON.stringify(sourcePitch));
    assert.equal(sourcePitch.wet,sourcePitchBefore.wet);assert.equal(sourcePitch.revision,sourcePitchBefore.revision);
    await page.$eval("[data-source-speed]",e=>{e.value="0";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().transport.source.speed===0);
    const fixedSource=await page.evaluate(()=>fixtureEngine.getState().transport.source.frame);
    await page.evaluate(()=>new Promise(r=>setTimeout(r,120)));
    const heldSource=await page.evaluate(()=>({frame:fixtureEngine.getState().transport.source.frame,levels:fixtureEngine.analysis.readOutput().data.levels}));
    assert.equal(heldSource.frame,fixedSource);assert.ok(heldSource.levels.some(c=>c.rms>.01),JSON.stringify(heldSource));
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!fixtureEngine.getState().transport.running);
    await page.click('[data-action="source-unit"]');await page.waitForFunction(()=>fixtureEngine.getState().transport.source.speed===1);
    await page.select("[data-source-boundary]","zero");await page.waitForFunction(()=>fixtureEngine.getState().transport.source.boundary==="zero");
    await page.select("[data-reverb-target]","ir");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="ir-spectral",{timeout:30000});
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.spectral.speed),.5);
    // A distinct T3 finite experiment: new excitation stops while prior
    // contribution age is held; its actual carrier continues in Wet output.
    assert.ok(await page.evaluate(()=>fixtureEngine.compare.describe("A")),"saved same-material comparison still exists");
    await page.select("[data-source]","impulse");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.source.kind==="impulse",{timeout:30000});
    await page.waitForFunction(()=>fixtureEngine.compare.describe("A")===null&&document.querySelector('[data-action="recall-a"]').disabled);
    await page.$eval(".contribution-experiment",e=>e.open=true);
    await page.evaluate(()=>{
      for(const [name,value] of Object.entries({"hold-start":.02,"hold-end":.35,excitation:.01,output:.5,resume:1}))
        document.querySelector("[data-t3-"+name+"]").value=String(value);
    });
    await page.click('[data-action="t3-reference"]');
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="integrated-reference",{timeout:30000});
    const t3=await page.evaluate(async()=>{
      const state=fixtureEngine.getState(),c=state.applied.contribution;
      const dry=await fixtureEngine.analysis.readWave({series:"dry",start:6000,frames:2048});
      const wet=await fixtureEngine.analysis.readWave({series:"wet",start:6000,frames:2048});
      if(dry.status!=="accepted"||wet.status!=="accepted")throw Error("T3 PCM unavailable");
      const a=wet.data.channels[0],mean=a.reduce((s,v)=>s+v,0)/a.length;
      return {c,drySilent:dry.data.channels.every(c=>c.every(v=>v===0)),
        wetVariance:a.reduce((s,v)=>s+(v-mean)**2,0)/a.length,
        length:state.applied.timeline.length,live:fixtureEngine.capabilities().integrated};
    });
    assert.equal(t3.c.history.excitations,1);assert.equal(t3.length,24000);assert.equal(t3.drySilent,true);
    assert.ok(t3.wetVariance>1e-8,JSON.stringify(t3));assert.equal(t3.live,false);
    await page.select("[data-solo]","wet");
    await page.waitForFunction(()=>fixtureEngine.getState().applied.mix.solo==="wet",{timeout:30000});
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.position.frame===0);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.position.frame>=6000&&fixtureEngine.getState().transport.running,{timeout:30000});
    const heard=await page.evaluate(()=>{
      const r=fixtureEngine.analysis.readOutput();
      if(r.status!=="accepted"||r.data.basis!=="post-protection-webaudio")throw Error("actual T3 output unavailable");
      return {rms:Math.max(...r.data.levels.map(c=>c.rms)),peak:Math.max(...r.data.levels.map(c=>c.peak))};
    });
    assert.ok(heard.rms>1e-4&&heard.peak<=.901,JSON.stringify(heard));
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.position.frame===0);
    await page.select("[data-strategy]","normal");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="normal",{timeout:30000});
    for(const [width,height] of [[390,844],[1280,800],[844,390]]){
      // Preserve the mobile emulation flags: changing them can reload the page.
      await page.setViewport({width,height,isMobile:true,hasTouch:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    await page.click('[data-action="stop"]');await page.waitForFunction(()=>fixtureEngine.getState().transport.position.frame===0);
    const sourceFile=await page.$("[data-source-file]");
    await sourceFile.uploadFile(resolve("tests/fixtures/three-minute-stereo-44k.mp3"));
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.source.name==="three-minute-stereo-44k.mp3",{timeout:30000});
    await page.waitForFunction(()=>document.querySelector("[data-source-duration-row]").hidden);
    assert.equal(await page.$eval("[data-comparison-series]",el=>[...el.options].some(o=>o.value==="dry")),false);
    assert.equal(await page.$eval("[data-spectrogram-series]",el=>[...el.options].some(o=>o.value==="dry")),false);
    await page.$eval("[data-source-detail]",el=>el.open=false);
    await page.$eval(".spectrogram",el=>el.open=true);
    await page.select("[data-spectrogram-series]","source");
    await page.waitForFunction(()=>Number(document.querySelector("[data-spectrogram]").dataset.windowEnd)>0);
    await page.$eval("[data-common-position]",el=>{el.value="90";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>{const el=document.querySelector("[data-spectrogram]"),f=fixtureEngine.getState().transport.source?.frame;
      return f>0&&Number(el.dataset.windowStart)<f&&Number(el.dataset.windowEnd)>f&&Number(el.dataset.windowStart)>0;},{timeout:30000});
    await page.$eval(".spectrogram",el=>el.open=false);
    await page.click('[data-action="stop"]');await page.waitForFunction(()=>fixtureEngine.getState().transport.position.frame===0);

    await page.select("[data-reverb-target]","wet");
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="wet-spectral",{timeout:30000});
    await page.waitForFunction(()=>!document.querySelector("[data-overview-actions]").hidden);
    const deferred=await page.evaluate(()=>({ready:document.querySelector("[data-ir-wave] [data-overview]").dataset.ready,
      status:document.querySelector("[data-overview-status]").textContent,frames:fixtureEngine.analysis.describe("wet").frames,
      basis:fixtureEngine.analysis.describe("wet").basis}));
    assert.equal(deferred.ready,"0");assert.match(deferred.status,/全体未計算/);
    assert.equal(deferred.basis,"constructed-wet");assert.ok(deferred.frames>3*60*40000);
    // A long-file metadata check alone cannot establish end-to-end seeking
    // or playback in the Wet-only interval. Retain the existing fixture and
    // use ordinary B controls; positive placement makes that interval wide
    // enough to measure independently of browser scheduling jitter.
    await page.$eval("[data-placement]",e=>{e.value="2000";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>{const s=fixtureEngine.getState(),p=s.applied?.materials.placement;
      return p&&p.frames/p.sampleRate===2&&!s.pending.length;},{timeout:30000});
    const bounds=await page.evaluate(()=>{
      const s=fixtureEngine.getState(),w=fixtureEngine.analysis.describe("wet");
      return {sourceFrames:s.applied.source.frames,sourceRate:s.applied.source.sampleRate,
        wetFrames:w.frames,wetRate:w.sampleRate,origin:w.origin};
    });
    assert.equal(bounds.origin,0);
    const sourceEnd=bounds.sourceFrames/bounds.sourceRate;
    assert.ok(bounds.wetFrames/bounds.wetRate>sourceEnd+1.9,JSON.stringify(bounds));
    const tailTime=sourceEnd+.15,tailFrame=Math.round(tailTime*bounds.wetRate);
    await page.$eval("[data-common-position]",(e,v)=>{e.value=String(v);e.dispatchEvent(new Event("change"));},sourceEnd-.2);
    await page.waitForFunction(t=>{const s=fixtureEngine.getState();return Math.abs(s.transport.position.frame/s.applied.timeline.sampleRate-t)<.01;},{timeout:30000},sourceEnd-.2);
    await page.$eval("[data-source-speed]",e=>{e.value="0";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().transport.source?.speed===0,{timeout:30000});
    const fixed=await page.evaluate(()=>fixtureEngine.getState().transport.source.frame);
    assert.ok(fixed>=bounds.sourceFrames-.22*bounds.sourceRate);
    await page.$eval("[data-reference]",(e,v)=>{e.value=String(v);e.dispatchEvent(new Event("change"));},tailTime);
    await page.waitForFunction(f=>Math.abs(fixtureEngine.getState().transport.wet?.frame-f)<2,{timeout:30000},tailFrame);
    assert.equal(await page.evaluate(()=>fixtureEngine.getState().transport.source.frame),fixed);
    const tailPCM=await page.evaluate(async start=>{
      const wet=await fixtureEngine.analysis.readWave({series:"wet",start,frames:2048});
      const dry=await fixtureEngine.analysis.readWave({series:"dry",start,frames:2048});
      return {wet:wet.status,dry:dry.status,wetChannels:wet.data?.channels.length,
        wetFinite:wet.data?.channels.every(c=>c.length===2048&&c.every(Number.isFinite)),
        dryZero:dry.data?.channels.every(c=>c.length===2048&&c.every(v=>v===0))};
    },tailFrame);
    assert.deepEqual(tailPCM,{wet:"accepted",dry:"accepted",wetChannels:2,wetFinite:true,dryZero:true});
    await page.click('[data-action="play"]');
    await page.waitForFunction(f=>{const s=fixtureEngine.getState();return s.transport.running&&s.transport.wet?.frame>f+2048;},{timeout:30000},tailFrame);
    const tailPlayback=await page.evaluate(()=>{const s=fixtureEngine.getState();return {source:s.transport.source.frame,wet:s.transport.wet.frame,error:s.error};});
    assert.equal(tailPlayback.source,fixed);
    assert.ok(tailPlayback.wet>tailFrame&&tailPlayback.wet<bounds.wetFrames,JSON.stringify(tailPlayback));
    assert.equal(tailPlayback.error,null);
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>!fixtureEngine.getState().transport.running&&fixtureEngine.getState().transport.position.frame===0,{timeout:30000});
    assert.ok(!requests.some(p=>/^\/(app|app-a|prototype)\//.test(p)),JSON.stringify(requests));
    assert.deepEqual(errors,[]);await page.evaluate(()=>fixtureDispose());
  }finally{await cleanupTestProcesses(browser,[server]);}
});
