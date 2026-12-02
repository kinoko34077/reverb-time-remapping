import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B A/B restores independent source settings and a frozen anchor on the same materials",async()=>{
  const port=18802,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.e=(await import("/app-b/main.mjs")).engine;});
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running,{timeout:30000});
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    await page.select("[data-reverb-target]","wet");
    await page.waitForFunction(()=>e.getState().applied?.materials.strategy==="wet-spectral",{timeout:30000});
    // Use only visible controls for the common transport path.
    const visible=await page.evaluate(()=>["choose-source","choose-ir"].every(n=>{
      const el=document.querySelector('[data-action="'+n+'"]');return el.getBoundingClientRect().width>0&&!el.closest("details");
    }));
    assert.equal(visible,true);
    await page.waitForFunction(()=>Number(document.querySelector("[data-source-wave] [data-overview]").dataset.ready)>0);
    const sourceOverview=await page.$("[data-source-wave] [data-overview]");
    const box=await sourceOverview.boundingBox();
    assert.ok(box&&box.width>0);
    await page.mouse.click(box.x+box.width*.2,box.y+box.height/2);
    await page.waitForFunction(()=>{
      const s=e.getState();return s.transport.position.frame>0&&s.transport.wet.frame===s.transport.position.frame;
    },{timeout:10000});
    const coords=await page.evaluate(()=>{const t=e.getState().applied.timeline;return {first:Math.round(.35*t.sampleRate)-t.start,second:Math.round(.4*t.sampleRate)-t.start,wet:Math.round(.5*t.sampleRate),origin:t.start};});
    const typePosition=async(selector,value,commit="Enter")=>{
      await page.click(selector);
      await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");
      await page.keyboard.type(value);await page.keyboard.press(commit);
    };
    const waitPositions=async(source,wet)=>{
      try{await page.waitForFunction((source,wet)=>{const s=e.getState();return s.transport.position.frame===source&&s.transport.wet.frame===wet;},{timeout:10000},source,wet);}
      catch(error){const observed=await page.evaluate(()=>({transport:e.getState().transport,timeline:e.getState().applied.timeline,common:document.querySelector("[data-common-position]").value,reference:document.querySelector("[data-reference]").value,status:document.querySelector("[data-status]").textContent}));throw Error("seek expected "+JSON.stringify({source,wet,coords})+" observed "+JSON.stringify(observed),{cause:error});}
    };
    await typePosition("[data-common-position]","0.35");
    await waitPositions(coords.first,coords.first);
    await typePosition("[data-reference]","0.5","Tab");
    await waitPositions(coords.first,coords.wet);
    await typePosition("[data-common-position]","0.4");
    await waitPositions(coords.second,coords.second);
    const set=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    // Current-position markers are real source coordinates, independent of
    // the signed comparison origin. Waveform and numeric bounds share them.
    await typePosition("[data-common-position]","0.2");
    await page.waitForFunction(()=>e.getState().transport.source.frame===9600);
    await page.click('[data-action="source-start-here"]');
    await page.waitForFunction(()=>e.getState().transport.source.start===9600);
    await typePosition("[data-common-position]","0.7");
    await page.waitForFunction(()=>e.getState().transport.source.frame===33600);
    await page.click('[data-action="source-end-here"]');
    await page.waitForFunction(()=>e.getState().transport.source.end===33600);
    assert.equal(await page.$eval("[data-source-start]",el=>el.valueAsNumber),.2);
    assert.equal(await page.$eval("[data-source-end]",el=>el.valueAsNumber),.7);
    await page.waitForFunction(()=>!document.querySelector("[data-source-wave] [data-range]").hidden&&!document.querySelector("[data-source-wave] [data-range-move]").hidden);
    await typePosition("[data-common-position]","0.4");
    await waitPositions(coords.second,coords.second);
    await page.select("[data-source-boundary]","repeat");
    await page.waitForFunction(()=>e.getState().transport.source.boundary==="repeat");
    await set("[data-source-speed]",0);
    await page.waitForFunction(()=>e.getState().transport.source.speed===0);
    const frozen=await page.evaluate(()=>e.getState().transport.source.frame);
    await page.click('[data-action="save-a"]');
    await page.waitForFunction(()=>e.compare.describe("A")?.source?.speed===0);
    await set("[data-source-speed]",1);
    await page.waitForFunction(()=>e.getState().transport.source.speed===1);
    await page.select("[data-source-boundary]","zero");
    await page.waitForFunction(()=>e.getState().transport.source.boundary==="zero");
    await page.click('[data-action="save-b"]');
    await page.waitForFunction(()=>e.compare.describe("B")?.source?.speed===1);
    await page.click('[data-action="recall-a"]');
    await page.waitForFunction(()=>e.getState().transport.source?.speed===0&&e.getState().transport.source?.boundary==="repeat",{timeout:30000});
    const restored=await page.evaluate(()=>e.getState().transport.source);
    assert.equal(restored.start,9600);assert.equal(restored.end,33600);assert.equal(restored.frame,frozen);
    assert.equal(await page.$eval("[data-source-speed]",el=>el.valueAsNumber),0);
    await page.click('[data-action="recall-b"]');
    await page.waitForFunction(()=>e.getState().transport.source?.speed===1&&e.getState().transport.source?.boundary==="zero",{timeout:30000});
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
