import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("normal and detail share real audio state; direct IR operation and bypass restore",async()=>{
  const port=18793,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    await page.evaluateOnNewDocument(()=>{
      window.__kernelRequests=0;
      const Native=window.Worker;
      window.Worker=class extends Native{postMessage(message,...rest){window.__kernelRequests++;super.postMessage(message,...rest);}};
      const create=AudioContext.prototype.createWaveShaper;
      AudioContext.prototype.createWaveShaper=function(){
        const node=create.call(this),tap=this.createAnalyser();tap.fftSize=2048;node.connect(tap);window.__operationOutput=tap;return node;
      };
    });
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto("http://127.0.0.1:"+port+"/app/"))?.ok();}catch{}
      if(!ready)await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(ready);
    await page.evaluate(()=>{
      document.querySelector("#source").value="sine";
      document.querySelector("#ir").value="delay";
      document.querySelector("#ir-length").value=".1";
    });
    await page.click("#prepare");
    const idle=()=>page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:15000});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true");await idle();
    const route=mode=>page.waitForFunction(m=>document.querySelector('[data-mode="'+m+'"]').getAttribute("aria-pressed")==="true"&&!document.querySelector("#play").disabled,{timeout:15000},mode);
    await route("normal");
    assert.equal(await page.$eval("#operation-detail",e=>e.hidden),true);
    await page.click("#ir-speed-hold");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes("/ 0×")&&!document.querySelector("#play").disabled,{timeout:20000});
    await route("ir-spectral");
    const initial=await page.evaluate(()=>({speed:document.querySelector("#ir-spectral-speed").value,
      rangeStart:document.querySelector("#ir-spectral-range-start").value,rangeEnd:document.querySelector("#ir-spectral-range-end").value,
      source:document.querySelector("#source").value,ir:document.querySelector("#ir").value,mix:document.querySelector("#wet").value,
      requests:window.__kernelRequests}));
    assert.equal(initial.speed,"0");assert.ok(initial.requests>0);
    await page.click("#play");await idle();
    await page.waitForFunction(()=>{
      const pcm=new Float32Array(window.__operationOutput.fftSize);window.__operationOutput.getFloatTimeDomainData(pcm);
      return pcm.every(Number.isFinite)&&Math.max(...pcm)-Math.min(...pcm)>.01;
    });
    const before=await page.$eval("#seek",e=>Number(e.value));
    await page.click("#detail-toggle");
    assert.equal(await page.$eval("#operation-detail",e=>e.hidden),false);
    await page.click("#detail-toggle");
    assert.equal(await page.$eval("#operation-detail",e=>e.hidden),true);
    await page.waitForFunction(frame=>Number(document.querySelector("#seek").value)>frame,{timeout:3000},before);
    assert.equal(await page.$eval("#transport-state",e=>e.dataset.running),"true");
    await page.click("#pause");await idle();
    const snapshot=await page.evaluate(()=>({speed:document.querySelector("#ir-spectral-speed").value,
      rangeStart:document.querySelector("#ir-spectral-range-start").value,rangeEnd:document.querySelector("#ir-spectral-range-end").value,
      source:document.querySelector("#source").value,ir:document.querySelector("#ir").value,mix:document.querySelector("#wet").value,
      requests:window.__kernelRequests}));
    assert.deepEqual(snapshot,initial,"view-only transition must not change settings or request a new kernel");
    const pausedFrame=await page.$eval("#seek",e=>Number(e.value));
    await page.click("#bypass");await route("dry");
    assert.equal(await page.$eval("#seek",e=>Number(e.value)),pausedFrame);
    assert.equal(await page.$eval("#bypass",e=>e.getAttribute("aria-pressed")),"true");
    await page.click("#bypass");await route("ir-spectral");
    assert.equal(await page.$eval("#ir-spectral-speed",e=>e.value),"0");
    assert.equal(await page.$eval("#seek",e=>Number(e.value)),pausedFrame);
    await page.click("#detail-toggle");
    await page.select("#processing-target","wet");await route("wet-spectral");
    await page.select("#processing-strategy","raw");await route("wet-buffer");
    await page.select("#processing-target","input");await route("ir-window");
    await page.select("#processing-strategy","identity");await route("normal");
    await page.select("#processing-placement","reverse");await route("reverse");
    await page.click("#detail-toggle");await route("reverse");
    await page.click("#normal-reverb");await route("normal");
    assert.equal(await page.$eval("#source",e=>e.value),initial.source);
    assert.equal(await page.$eval("#ir",e=>e.value),initial.ir);
    assert.equal(await page.$eval("#wet",e=>e.value),initial.mix);
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
