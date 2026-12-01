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
      window.AudioContext=class extends Native{constructor(options){super({...options,sampleRate:48000});}};
    });
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{const m=await import("/app-b/main.mjs");window.e=m.engine;});
    await page.$eval("[data-source-file]",el=>el.closest("details").open=true);
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    await page.$eval("[data-source-duration]",el=>{el.value="8";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied.source.frames===384000);
    await page.$eval("[data-ir-file]",el=>el.closest("details").open=true);
    await page.select("[data-ir]","delay");
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.kind==="delay");
    await page.$eval("[data-ir-duration]",el=>{el.value=".5";el.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>e.getState().applied.ir.frames===24000);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running&&e.getState().transport.position.frame>32000);
    await page.waitForFunction(()=>e.analysis.readBranches().status==="accepted");
    const capture=()=>page.evaluate(()=>{
      const s=e.getState(),r=e.analysis.readBranches();
      return {frame:s.transport.position.frame,gate:s.transport.excitation,revision:s.applied.revision,
        series:e.analysis.describe("wet").seriesRevision,dry:r.data?.dry.levels.map(c=>c.rms),wet:r.data?.wet.levels.map(c=>c.rms)};
    });
    const before=await capture();assert.ok(before.dry?.some(v=>v>.05));
    // Use the actual UI action, and take an early snapshot before the .5s delay elapses.
    await page.click('[data-action="excitation"]');
    await page.waitForFunction(()=>e.getState().transport.excitation?.enabled===false);
    await new Promise(r=>setTimeout(r,95));
    const tail=await capture();
    assert.equal(tail.gate.history,"actual-only");
    assert.ok(tail.dry?.every(v=>v<.002)&&tail.wet?.some(v=>v>.01),JSON.stringify(tail));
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
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
