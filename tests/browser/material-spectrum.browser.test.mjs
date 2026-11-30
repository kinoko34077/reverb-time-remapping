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
    let ready=false;
    for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(()=>{document.querySelector("#source").value="sine";document.querySelector("#frequency").value="468.75";document.querySelector("#ir").value="delay";document.querySelector("#ir-length").value=".1";});
    await page.click("#play");
    await page.waitForFunction(()=>document.querySelector("#material-spectrum").dataset.analysis==="ready"&&document.querySelector("#transport-state").dataset.running==="true",{timeout:30000});
    await page.click("#pause");
    await page.waitForFunction(()=>!document.querySelector("#play").disabled&&document.querySelector("#transport-state").dataset.running==="false");
    await page.$eval("#seek",e=>{e.value=String(Math.round(Number(e.max)*.5));e.dispatchEvent(new Event("input"));e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#play").disabled&&Math.abs(Number(document.querySelector("#material-spectrum").dataset.frame)-Number(document.querySelector("#seek").value))<=1);
    await page.$eval("#material-spectrum",e=>e.scrollIntoView({block:"center"}));
    const xy=await page.$eval("#material-spectrum",e=>{const r=e.getBoundingClientRect();return {x:r.left+36+Math.log10(468.75/20)/Math.log10(20000/20)*(r.width-44),y:r.top+40};});
    await page.touchscreen.tap(xy.x,xy.y);
    const result=await page.$eval("#material-spectrum",e=>({hz:Number(e.dataset.measureHz),dry:Number(e.dataset.measureDryDb),wet:Number(e.dataset.measureWetDb),frame:Number(e.dataset.frame),bin:Number(e.dataset.binHz),text:document.querySelector("#material-spectrum-measurement").textContent}));
    assert.ok(Math.abs(result.hz-468.75)<=result.bin,JSON.stringify(result));
    // Compare actual fixture PCM and common measurement API independently of
    // the view; the convolution fixture's phase and signed origin are real.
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
    // The time-frequency map is sampled from actual finite Wet, not a
    // decorative heatmap; verify the selected time/bin against PCM.
    await page.click("#spectrogram-toggle");
    await page.waitForFunction(()=>document.querySelector("#material-spectrogram").dataset.analysis==="ready",{timeout:30000});
    const measureSpec=async(fraction=.5)=>{
      await page.$eval("#material-spectrogram",e=>e.scrollIntoView({block:"center"}));
      const xy=await page.$eval("#material-spectrogram",(e,fraction)=>{const r=e.getBoundingClientRect();return {x:r.left+36+(r.width-44)*fraction,y:r.top+8+(r.height-32)*(1-Math.log10(468.75/20)/Math.log10(20000/20))};},fraction);
      await page.touchscreen.tap(xy.x,xy.y);
      return page.$eval("#material-spectrogram",e=>({frame:Number(e.dataset.measureFrame),time:Number(e.dataset.measureTime),hz:Number(e.dataset.measureHz),db:Number(e.dataset.measureDb),cols:Number(e.dataset.columns)}));
    };
    const wetSpec=await measureSpec();
    assert.ok(wetSpec.cols<=128&&wetSpec.cols>0&&Number.isFinite(wetSpec.db),JSON.stringify(wetSpec));
    const expectedSpec=await page.evaluate(async point=>{
      const {makeSource,makeIR}=await import("/src/materials.mjs");
      const {prepareComparison}=await import("/src/comparison-session.mjs");
      const {createPCMSpectrum}=await import("/shared/atf/pcm-spectrum.mjs");
      const session=await prepareComparison(makeSource("sine",{frequency:468.75}),makeIR("delay",{seconds:.1}));
      const analyzer=createPCMSpectrum({sampleRate:session.sampleRate}),result=analyzer.measure({channels:session.signals.normal.channels,centerFrame:point.frame});
      return {db:result.db[Math.round(point.hz/result.binHz)],time:session.timeline.timeAtFrame(point.frame)};
    },wetSpec);
    assert.ok(Math.abs(wetSpec.db-expectedSpec.db)<.01&&Math.abs(wetSpec.time-expectedSpec.time)<1e-8,JSON.stringify({wetSpec,expectedSpec}));
    await page.select("#spectrogram-target","ir");
    await page.waitForFunction(()=>document.querySelector("#material-spectrogram").dataset.analysis==="ready"&&document.querySelector("#material-spectrogram-summary").textContent.startsWith("原IR"));
    const irSpec=await measureSpec(.01);
    assert.ok(irSpec.time>=0&&irSpec.time<.1&&Number.isFinite(irSpec.hz),JSON.stringify(irSpec));
    const irExpected=await page.evaluate(async point=>{
      const {makeIR}=await import("/src/materials.mjs");
      const {createPCMSpectrum}=await import("/shared/atf/pcm-spectrum.mjs");
      const ir=makeIR("delay",{seconds:.1}),result=createPCMSpectrum({sampleRate:ir.sampleRate}).measure({channels:ir.channels,centerFrame:point.frame});
      return String(result.db[Math.round(point.hz/result.binHz)]);
    },irSpec);
    assert.equal(String(irSpec.db),irExpected);
    await page.select("#spectrogram-target","wet");
    await page.click("#bypass");
    await page.waitForFunction(()=>document.querySelector("#material-spectrum").dataset.analysis==="unavailable");
    assert.equal(await page.$eval("#material-spectrum",e=>e.dataset.measureDryDb),undefined);
    await page.waitForFunction(()=>document.querySelector("#material-spectrogram").dataset.analysis==="unavailable");
    assert.equal(await page.$eval("#material-spectrogram",e=>e.dataset.measureDb),undefined);
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
