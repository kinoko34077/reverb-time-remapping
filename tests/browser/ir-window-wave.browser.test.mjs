import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B IR waveform preserves endpoint drag geometry, reference scroll and visual zoom",async()=>{
  const port=18775;
  const server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app-b/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.evaluate(async()=>{window.e=(await import("/app-b/main.mjs")).engine;});
    const field=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    const accepted=predicate=>page.waitForFunction(predicate,{timeout:30000});
    await page.select("[data-source]","sine");
    await accepted(()=>e.getState().applied?.materials.source.kind==="sine"&&!e.getState().pending.length);
    await page.select("[data-ir]","delay");
    await accepted(()=>e.getState().applied?.materials.ir.kind==="delay"&&!e.getState().pending.length);
    await field("[data-ir-duration]",.2);
    await accepted(()=>e.getState().applied?.ir.frames===9600&&!e.getState().pending.length);
    await field("[data-end]",.14);
    await accepted(()=>e.getState().applied?.irRange.end===6720&&!e.getState().pending.length);
    await field("[data-start]",.04);
    await accepted(()=>e.getState().applied?.irRange.start===1920&&!e.getState().pending.length);
    const canvas=await page.$("[data-ir-wave] [data-detail]");
    await canvas.evaluate(el=>el.scrollIntoView({block:"center"}));
    const marker=()=>page.$eval("[data-ir-wave] [data-edge-a]",el=>({hidden:el.hidden,x:el.getBoundingClientRect().left+el.getBoundingClientRect().width/2,y:el.getBoundingClientRect().top+el.getBoundingClientRect().height/2,left:el.style.left}));
    const range=()=>page.evaluate(()=>({range:e.getState().applied.irRange,revision:e.getState().applied.revision}));
    const interaction=()=>page.$eval("[data-ir-wave] .detail-wave",el=>el.dataset.interaction);
    await accepted(()=>!document.querySelector("[data-ir-wave] [data-edge-a]").hidden&&
      Number(document.querySelector("[data-ir-wave] [data-detail]").dataset.spanFrames)>0);
    const prior=await range(),m=await marker(),box=await canvas.boundingBox(),y=m.y;
    assert.equal(m.hidden,false);
    const targetX=Math.min(box.x+box.width-20,m.x+40);
    await page.mouse.move(m.x,y);await page.mouse.down();
    assert.equal(await interaction(),"a");
    await page.mouse.move(targetX,y,{steps:4});
    const first=await marker();
    assert.ok(first.x>m.x+5,JSON.stringify({m,first}));
    // The shared editor may repaint while held. The same pointer coordinate
    // must not advance A again and must not prepare a candidate.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.mouse.move(targetX,y);
    const stationary=await marker();
    assert.ok(Math.abs(stationary.x-first.x)<1,JSON.stringify({first,stationary}));
    assert.equal((await range()).revision,prior.revision);
    await page.mouse.up();
    await accepted(()=>e.getState().applied.irRange.start>1920&&!e.getState().pending.length);
    const edited=await range();
    assert.equal(edited.range.end,prior.range.end);
    assert.ok(edited.range.start<edited.range.end);
    await accepted(()=>!document.querySelector("[data-ir-wave] [data-edge-a]").hidden);
    const repainted=await marker(),rect=await canvas.boundingBox(),midY=rect.y+rect.height/2;
    await page.mouse.move(repainted.x,repainted.y);await page.mouse.down();
    assert.equal(await interaction(),"a","the repainted handle remains directly selectable");
    await page.mouse.up();
    // In B, plain scroll moves IR reference (not the legacy window-start
    // field); the range belongs to its explicit endpoint/move handle.
    await page.mouse.move(rect.x+rect.width*.75,midY);
    await page.mouse.wheel({deltaY:25});
    await accepted(()=>e.getState().applied?.materials.strategy==="ir-spectral"&&!e.getState().pending.length);
    const scrolled=await page.evaluate(()=>({reference:e.getState().applied.spectral.startFrame,
      range:e.getState().applied.irRange,revision:e.getState().applied.revision,
      span:Number(document.querySelector("[data-ir-wave] [data-detail]").dataset.spanFrames)}));
    assert.ok(scrolled.reference>edited.range.start,JSON.stringify(scrolled));
    assert.equal(scrolled.range.start,edited.range.start);assert.equal(scrolled.range.end,edited.range.end);
    await page.keyboard.down("Control");await page.mouse.wheel({deltaY:-100});await page.keyboard.up("Control");
    await page.waitForFunction(span=>Number(document.querySelector("[data-ir-wave] [data-detail]").dataset.spanFrames)<span,{},scrolled.span);
    assert.equal((await range()).revision,scrolled.revision);
    assert.equal(await page.evaluate(()=>e.getState().applied.spectral.startFrame),scrolled.reference);
    await page.mouse.wheel({deltaY:-25});
    await page.waitForFunction(reference=>e.getState().applied.spectral.startFrame<reference&&!e.getState().pending.length,{timeout:30000},scrolled.reference);
    // B's explicit boundary is a half-open range; scrolling near its
    // material end changes reference without modifying its selected width.
    await field("[data-end]",.2);
    await accepted(()=>e.getState().applied.irRange.end===9600&&!e.getState().pending.length);
    await field("[data-start]",.15);
    await accepted(()=>e.getState().applied.irRange.start===7200&&!e.getState().pending.length);
    await field("[data-reference]",.15);
    await accepted(()=>e.getState().applied.spectral.startFrame===7200&&!e.getState().pending.length);
    await page.mouse.wheel({deltaY:20});
    await accepted(()=>e.getState().applied.spectral.startFrame>7200&&!e.getState().pending.length);
    const final=await page.evaluate(()=>({range:e.getState().applied.irRange,reference:e.getState().applied.spectral.startFrame}));
    assert.equal(final.range.start,7200);assert.equal(final.range.end,9600);
    assert.ok(final.reference<9600,JSON.stringify(final));
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
