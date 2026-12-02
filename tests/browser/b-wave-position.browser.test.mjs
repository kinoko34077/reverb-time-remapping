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
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
