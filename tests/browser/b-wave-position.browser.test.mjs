import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B source overview and detail distinguish applied position from viewport and keyboard navigation",async()=>{
  const port=18805,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewport({width:1200,height:850});
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.e=(await import("/app-b/main.mjs")).engine;});
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running,{timeout:30000});
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    await page.waitForFunction(()=>e.getState().applied&&Number(document.querySelector("[data-source-wave] [data-overview]").dataset.ready)>0,{timeout:30000});
    await page.click("[data-source-detail] > summary");
    await page.waitForFunction(()=>!document.querySelector("[data-source-wave] [data-overview-viewport]").hidden);
    const overview=await page.$("[data-source-wave] [data-overview]"),box=await overview.boundingBox();
    await page.mouse.click(box.x+box.width*.7,box.y+box.height/2);
    await page.waitForFunction(()=>{
      const s=e.getState(),source=s.applied.source,t=s.applied.timeline;
      const f=Math.min(source.frames-1,Math.max(0,Math.round((t.start+s.transport.position.frame)/t.sampleRate*source.sampleRate)));
      return f>source.frames*.6&&Number(document.querySelector("[data-source-wave] [data-detail-position]").dataset.frame)===f;
    },{timeout:10000});
    await page.focus("[data-source-wave] [data-detail]");
    await page.keyboard.press("Home");
    await page.waitForFunction(()=>Number(document.querySelector("[data-source-wave] [data-detail-position]").dataset.frame)===0&&Number(document.querySelector("[data-source-wave] [data-overview]").getAttribute("aria-valuenow"))===0);
    // With the applied position and viewport stable, the RTR adapter must
    // not repeatedly mutate its own overlay DOM on the paused paint path.
    const overlayWrites=await page.evaluate(async()=>{
      for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);
      let writes=0;
      const observer=new MutationObserver(records=>{writes+=records.length;});
      for(const el of document.querySelectorAll("[data-source-wave] [data-detail-position], [data-source-wave] [data-overview-viewport]"))
        observer.observe(el,{attributes:true});
      for(let i=0;i<12;i++)await new Promise(requestAnimationFrame);
      writes+=observer.takeRecords().length;observer.disconnect();
      return writes;
    });
    assert.equal(overlayWrites,0,"unchanged paused overlay should not write attributes");
    const applied=await page.evaluate(()=>e.getState().transport.position.frame);
    const width=await page.$eval("[data-source-wave] [data-overview-viewport]",el=>parseFloat(el.style.width));
    await page.click("[data-source-wave] [data-zoom-in]");
    await page.waitForFunction(w=>parseFloat(document.querySelector("[data-source-wave] [data-overview-viewport]").style.width)<w,{},width);
    assert.equal(await page.evaluate(()=>e.getState().transport.position.frame),applied);
    await page.click('[data-action="source-view"]');
    await page.focus("[data-source-wave] [data-detail]");
    await page.keyboard.press("End");
    assert.equal(await page.evaluate(()=>e.getState().transport.position.frame),applied);
    assert.equal(await page.$eval("[data-source-wave] [data-detail-position]",el=>Number(el.dataset.frame)),0);
    await page.click('[data-action="source-here"]');
    await page.waitForFunction(()=>!document.querySelector("[data-source-wave] [data-detail-position]").hidden);
    await page.click(".spectrogram > summary");
    await page.select("[data-spectrogram-series]","source");
    await page.waitForFunction(()=>{
      const g=document.querySelector("[data-spectrogram]"),w=document.querySelector("[data-source-wave] [data-overview-viewport]");
      const n=e.getState().applied.source.frames;
      return Math.abs(Number(g.dataset.windowStart)-parseFloat(w.style.left)*n/100)<=1&&Math.abs(Number(g.dataset.windowEnd)-(parseFloat(w.style.left)+parseFloat(w.style.width))*n/100)<=1;
    },{timeout:10000});
    const old=await page.$eval("[data-spectrogram]",g=>Number(g.dataset.windowEnd)-Number(g.dataset.windowStart));
    await page.click("[data-source-wave] [data-zoom-in]");
    await page.waitForFunction(old=>{const g=document.querySelector("[data-spectrogram]");return Number(g.dataset.windowEnd)-Number(g.dataset.windowStart)<old;},{timeout:10000},old);
    assert.equal(await page.evaluate(()=>e.getState().transport.position.frame),applied);
    assert.equal(await page.$eval("[data-spectrogram]",g=>Number(g.dataset.appliedFrame)),0);
    await page.click('[data-action="source-view"]');
    await page.click(".spectrogram > summary");
    const rects=()=>page.evaluate(()=>["play","pause","stop","bypass"].map(n=>{const r=document.querySelector('[data-action="'+n+'"]').getBoundingClientRect();return [r.x+scrollX,r.y+scrollY,r.width,r.height];}));
    await page.click(".analysis > summary");
    assert.equal(await page.$eval("[data-analysis-target]",el=>el.value),"output");
    await page.$eval('[data-action="play"]',el=>el.scrollIntoView({block:"center"}));
    const beforePlay=await rects(),scrollBefore=await page.evaluate(()=>scrollY);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running&&e.getState().transport.position.frame>4096);
    const observed=await page.evaluate(async()=>{
      const samples=[];let spectrumPaints=0;
      const spectrum=document.querySelector("[data-spectrum]"),ctx=spectrum.getContext("2d"),original=ctx.clearRect;
      ctx.clearRect=function(...args){spectrumPaints++;return original.apply(this,args);};
      for(let i=0;i<24;i++){const time=await new Promise(requestAnimationFrame);const el=document.querySelector("[data-source-wave] [data-detail-position]");samples.push({time,frame:Number(el.dataset.frame),left:parseFloat(el.style.left),applied:e.getState().transport.position.frame,display:e.transport.displayFrames().position});}
      ctx.clearRect=original;return {samples,spectrumPaints};
    });
    assert.ok(observed.spectrumPaints>=6,"actual spectrum should repaint at display cadence "+JSON.stringify(observed));
    assert.ok(new Set(observed.samples.map(x=>x.frame)).size>=18,"playhead should advance on most display frames "+JSON.stringify(observed));
    assert.ok(observed.samples.some(x=>x.display>x.applied),"real render clock should support interpolation between progress reports");
    assert.ok(observed.samples.every(x=>Math.abs(x.left-50)<1),"follow must keep the actual head centered "+JSON.stringify(observed));
    assert.deepEqual(await rects(),beforePlay,"output status must not move transport buttons");
    assert.equal(await page.evaluate(()=>scrollY),scrollBefore,"status must not scroll the page");
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!e.getState().transport.running);
    assert.deepEqual(await rects(),beforePlay);
    const idle=await page.evaluate(async()=>{
      await new Promise(r=>setTimeout(r,250)); // past final analyser window
      const ctx=document.querySelector("[data-spectrum]").getContext("2d"),original=ctx.clearRect;
      let paints=0,writes=0;
      ctx.clearRect=function(...args){paints++;return original.apply(this,args);};
      const observer=new MutationObserver(records=>{writes+=records.length;});
      observer.observe(document.querySelector("[data-output-level]"),{childList:true,subtree:true,characterData:true});
      for(let i=0;i<18;i++)await new Promise(requestAnimationFrame);
      observer.disconnect();ctx.clearRect=original;return {paints,writes};
    });
    assert.deepEqual(idle,{paints:0,writes:0},"paused workspace must not continuously measure or paint "+JSON.stringify(idle));
    const beforeWheel=await page.evaluate(()=>e.getState().transport.position.frame);
    const detail=await page.$("[data-source-wave] [data-detail]");await detail.evaluate(el=>el.scrollIntoView({block:"center"}));const d=await detail.boundingBox();
    await page.mouse.move(d.x+d.width/2,d.y+d.height/2);await page.mouse.wheel({deltaY:80});
    await page.waitForFunction(f=>e.getState().transport.position.frame!==f,{},beforeWheel);
    const beforeZoom=await page.evaluate(()=>e.getState().transport.position.frame);
    await page.keyboard.down("Control");await page.mouse.wheel({deltaY:-80});await page.keyboard.up("Control");
    assert.equal(await page.evaluate(()=>e.getState().transport.position.frame),beforeZoom,"zoom must not seek");
    const text=await page.$eval("[data-common-position]",el=>el.value);
    assert.ok((text.split(".")[1]??"").length<=3,"ordinary time display must not show sample precision");
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
