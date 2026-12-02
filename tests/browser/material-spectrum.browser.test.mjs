import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B finite Dry/Wet spectrum uses same real PCM window and touch measurement",async()=>{
  const port=18788,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    await page.evaluateOnNewDocument(()=>{
      const Native=window.AudioContext;
      window.AudioContext=class extends Native{constructor(options){super({...options,sampleRate:44100});}};
    });
    let ready=false;
    for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{const m=await import("/app-b/main.mjs");window.e=m.engine;});
    const field=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    await page.click("[data-source-params] > summary");
    await field("[data-source-frequency]",468.75);
    await page.waitForFunction(()=>e.getState().applied.materials.source.params.frequency===468.75);
    await page.select("[data-ir]","delay");
    await page.waitForFunction(()=>e.getState().applied.materials.ir.kind==="delay");
    await field("[data-ir-duration]",.1);
    await page.waitForFunction(()=>e.getState().applied.ir.frames===4800);
    const target=await page.evaluate(async()=>{
      const t=e.getState().applied.timeline,frame=Math.round(t.length*.5);
      const r=await e.transport.seek({domain:"comparison",sampleRate:t.sampleRate,frame});if(r.status!=="accepted")throw Error(JSON.stringify(r));return frame;
    });
    await page.click(".analysis summary");
    await page.select("[data-analysis-target]","material");
    await page.waitForFunction(frame=>{const s=document.querySelector("[data-spectrum]").dataset;return s.analysis==="ready"&&Number(s.dryFrame)===frame&&Number(s.wetFrame)===frame;},{timeout:30000},target);
    await page.$eval("[data-spectrum]",el=>el.scrollIntoView({block:"center"}));
    const xy=await page.$eval("[data-spectrum]",el=>{const r=el.getBoundingClientRect();return {x:r.left+36+Math.log10(468.75/20)/Math.log10(20000/20)*(r.width-44),y:r.top+40};});
    await page.touchscreen.tap(xy.x,xy.y);
    const result=await page.$eval("[data-spectrum]",el=>({hz:Number(el.dataset.measureHz),dry:Number(el.dataset.measureDryDb),wet:Number(el.dataset.measureWetDb),frame:Number(el.dataset.dryFrame),wetFrame:Number(el.dataset.wetFrame),bin:Number(el.dataset.binHz),basis:el.dataset.basis,text:document.querySelector("[data-measure]").textContent}));
    assert.equal(result.basis,"material");assert.equal(result.frame,target);assert.equal(result.wetFrame,target);
    assert.ok(Math.abs(result.hz-468.75)<=result.bin,JSON.stringify(result));
    const expected=await page.evaluate(async frame=>{
      const {makeSource,makeIR}=await import("/src/materials.mjs");
      const {prepareComparison}=await import("/src/comparison-session.mjs");
      const {createPCMSpectrum}=await import("/shared/atf/pcm-spectrum.mjs");
      const session=await prepareComparison(makeSource("sine",{frequency:468.75}),makeIR("delay",{seconds:.1}));
      const analyzer=createPCMSpectrum({sampleRate:session.sampleRate});
      return ["dry","normal"].map(mode=>Array.from(analyzer.measure({channels:session.signals[mode].channels,centerFrame:frame}).db));
    },result.frame);
    const bin=Math.round(result.hz/result.bin);
    assert.ok(Math.abs(result.dry-expected[0][bin])<.01,JSON.stringify(result));
    assert.ok(Math.abs(result.wet-expected[1][bin])<.01,JSON.stringify(result));
    assert.match(result.text,/Dry .*Wet .*dBFS/);
    const layout=await page.evaluate(()=>({w:innerWidth,scroll:document.documentElement.scrollWidth}));
    assert.ok(layout.scroll<=layout.w+1,JSON.stringify(layout));
    // Material remains an inspectable reference even while bypass is on;
    // do not mistake it for actual audio. Verify actual Wet branch separately.
    await page.click(".spectrogram summary");await page.select("[data-spectrogram-series]","wet");
    await page.waitForFunction(()=>document.querySelector("[data-spectrogram]").dataset.analysis==="ready",{timeout:30000});
    const measureSpec=async(fraction=.5)=>{
      await page.$eval("[data-spectrogram]",el=>el.scrollIntoView({block:"center"}));
      const xy=await page.$eval("[data-spectrogram]",(el,fraction)=>{const r=el.getBoundingClientRect();return {x:r.left+36+(r.width-44)*fraction,y:r.top+8+(r.height-32)*(1-Math.log10(468.75/20)/Math.log10(20000/20))};},fraction);
      await page.touchscreen.tap(xy.x,xy.y);
      return page.$eval("[data-spectrogram]",el=>({frame:Number(el.dataset.measureFrame),time:Number(el.dataset.measureTime),hz:Number(el.dataset.measureHz),db:Number(el.dataset.measureDb),cols:Number(el.dataset.columns)}));
    };
    const wetSpec=await measureSpec();assert.ok(wetSpec.cols<=128&&wetSpec.cols>0&&Number.isFinite(wetSpec.db),JSON.stringify(wetSpec));
    const expectedSpec=await page.evaluate(async point=>{
      const {makeSource,makeIR}=await import("/src/materials.mjs");
      const {prepareComparison}=await import("/src/comparison-session.mjs");
      const {createPCMSpectrum}=await import("/shared/atf/pcm-spectrum.mjs");
      const session=await prepareComparison(makeSource("sine",{frequency:468.75}),makeIR("delay",{seconds:.1}));
      const analyzer=createPCMSpectrum({sampleRate:session.sampleRate}),result=analyzer.measure({channels:session.signals.normal.channels,centerFrame:point.frame});
      return {db:result.db[Math.round(point.hz/result.binHz)],time:session.timeline.timeAtFrame(point.frame)};
    },wetSpec);
    assert.ok(Math.abs(wetSpec.db-expectedSpec.db)<.01&&Math.abs(wetSpec.time-expectedSpec.time)<1e-8,JSON.stringify({wetSpec,expectedSpec}));
    // Exercise the same B view with the actual bounded engine API and
    // deterministic overlapping viewports, without relying on playback timing.
    await page.evaluate(async()=>{
      const {createMaterialSpectrogramView}=await import("/ui/material-spectrogram-view.mjs");
      const details=document.createElement("details");details.open=true;
      const canvas=document.createElement("canvas");canvas.style.cssText="display:block;width:300px;height:180px";
      const summary=document.createElement("small"),measurement=document.createElement("output");
      details.append(summary,canvas,measurement);document.body.append(details);
      const view=createMaterialSpectrogramView({canvas,summary,measurement,details});
      const m=e.analysis.describe("source"),hop=Math.floor(m.frames/504),span=126*hop,start=4*hop;
      if(hop<2)throw Error("source fixture too short");
      let readColumns=0;
      const readSpectrogram=async request=>{readColumns+=request.columnCount;return e.analysis.readSpectrogram({series:"source",...request});};
      const update=(a,b)=>view.update({series:m,origin:m.origin,start:a,end:b,label:"source",readSpectrogram});
      window.movingSpec={canvas,view,details,hop,span,start,update,count:()=>readColumns};
      update(start,start+span);
    });
    await page.waitForFunction(()=>movingSpec.canvas.dataset.analysis==="ready",{timeout:30000});
    const moved=await page.evaluate(()=>{
      const s=movingSpec,before=s.count(),start=s.start+s.hop,end=start+s.span;
      s.update(start,end);
      return {before,ready:Number(s.canvas.dataset.readyColumns),columns:Number(s.canvas.dataset.columns),
        exact:Number(s.canvas.dataset.windowStart)===start&&Number(s.canvas.dataset.windowEnd)===end};
    });
    assert.equal(moved.before,126);assert.equal(moved.columns,126);assert.equal(moved.ready,125);assert.equal(moved.exact,true);
    await page.waitForFunction(()=>movingSpec.canvas.dataset.analysis==="ready",{timeout:30000});
    assert.equal(await page.evaluate(()=>movingSpec.count()),127,"one new analysis column per one-hop translation");
    const shifted=await page.evaluate(()=>{
      const s=movingSpec,start=s.start+s.hop+1,end=start+s.span;
      s.update(start,end);
      return {ready:Number(s.canvas.dataset.readyColumns),columns:Number(s.canvas.dataset.columns),
        exact:Number(s.canvas.dataset.windowStart)===start&&Number(s.canvas.dataset.windowEnd)===end};
    });
    assert.equal(shifted.ready,126);assert.equal(shifted.columns,127);assert.equal(shifted.exact,true);
    await page.waitForFunction(()=>movingSpec.canvas.dataset.analysis==="ready",{timeout:30000});
    assert.equal(await page.evaluate(()=>movingSpec.count()),128);
    // The cropped raster still measures the actual center, not the
    // translated viewport fraction or an old cell's new nominal position.
    const point=await page.evaluate(()=>{
      const el=movingSpec.canvas;el.scrollIntoView({block:"center"});
      const r=el.getBoundingClientRect();
      return {x:r.left+36+(r.width-44)*(.5+.5/126),y:r.top+8+(r.height-32)*(1-Math.log10(468.75/20)/Math.log10(20000/20))};
    });
    await page.touchscreen.tap(point.x,point.y);
    const checked=await page.evaluate(async()=>{
      const s=movingSpec,m=e.analysis.describe("source"),ds=s.canvas.dataset;
      const frame=Number(ds.measureFrame),hz=Number(ds.measureHz),db=Number(ds.measureDb);
      const exact=await e.analysis.readSpectrum({series:"source",centerFrame:frame,fftFrames:2048});
      if(exact.status!=="accepted")throw Error(JSON.stringify(exact));
      return {frame,expectedFrame:s.start+64*s.hop+Math.floor(s.hop/2),
        time:Number(ds.measureTime),expectedTime:(frame+m.origin)/m.sampleRate,
        db,expectedDb:exact.data.db[Math.round(hz/exact.data.binHz)]};
    });
    assert.equal(checked.frame,checked.expectedFrame);
    assert.ok(Math.abs(checked.time-checked.expectedTime)<1e-8&&Math.abs(checked.db-checked.expectedDb)<.01,JSON.stringify(checked));
    const reset=await page.evaluate(()=>{
      const s=movingSpec,m=e.analysis.describe("ir");
      s.view.update({series:m,origin:m.origin,start:0,end:m.frames,label:"IR",
        readSpectrogram:r=>e.analysis.readSpectrogram({series:"ir",...r})});
      return Number(s.canvas.dataset.readyColumns);
    });
    assert.equal(reset,0,"different applied series must not reuse previous columns");
    await page.waitForFunction(()=>movingSpec.canvas.dataset.analysis==="ready",{timeout:30000});
    await page.evaluate(()=>{movingSpec.view.dispose();movingSpec.details.remove();delete window.movingSpec;});
    await page.select("[data-spectrogram-series]","ir");
    await page.waitForFunction(()=>document.querySelector("[data-spectrogram]").dataset.analysis==="ready"&&document.querySelector("[data-spectrogram-status]").textContent.startsWith("IR"));
    const irSpec=await measureSpec(.01);
    assert.ok(irSpec.time>=0&&irSpec.time<.1&&Number.isFinite(irSpec.hz),JSON.stringify(irSpec));
    const irExpected=await page.evaluate(async point=>{
      const {makeIR}=await import("/src/materials.mjs");
      const {createPCMSpectrum}=await import("/shared/atf/pcm-spectrum.mjs");
      const ir=makeIR("delay",{seconds:.1}),result=createPCMSpectrum({sampleRate:ir.sampleRate}).measure({channels:ir.channels,centerFrame:point.frame});
      return String(result.db[Math.round(point.hz/result.binHz)]);
    },irSpec);
    assert.equal(String(irSpec.db),irExpected);
    await page.select("[data-spectrogram-series]","wet");
    await page.waitForFunction(()=>document.querySelector("[data-spectrogram]").dataset.analysis==="ready");
    await page.click('[data-action="bypass"]');
    await page.waitForFunction(()=>e.getState().applied.mix.bypass);
    assert.equal(await page.$eval("[data-spectrum]",el=>el.dataset.analysis),"ready");
    assert.match(await page.$eval("[data-analysis-basis]",el=>el.textContent),/実出力ではない/);
    assert.equal(await page.$eval("[data-spectrogram]",el=>el.dataset.analysis),"ready");
    assert.equal(await page.evaluate(()=>e.capabilities().liveBranches),true,"finite material must support native live branches across processing rates");
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running);
    await page.select("[data-analysis-target]","branches");
    // Capture the accepted observation in the same polling turn: a later
    // read can legitimately be pending after an analyser window is released.
    const actualHandle=await page.waitForFunction(()=>{
      if(document.querySelector("[data-spectrum]").dataset.basis!=="branches")return false;
      const result=e.analysis.readBranches();
      return result.status==="accepted"?result.data:false;
    });
    const actual=await actualHandle.jsonValue();
    await actualHandle.dispose();
    assert.equal(actual.sampleRate,44100);
    assert.ok(actual.dry.levels.some(c=>c.rms>.01)&&actual.wet.levels.every(c=>c.rms<.002),JSON.stringify(actual));
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
