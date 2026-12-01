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
    await page.click("[data-common-position]");
    await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");await page.keyboard.type("0.35");await page.keyboard.press("Enter");
    await page.waitForFunction(()=>{
      const s=e.getState();return s.transport.position.frame===16800&&s.transport.wet.frame===16800;
    },{timeout:10000});
    await page.click("[data-reference]");
    await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");await page.keyboard.type("0.5");await page.keyboard.press("Enter");
    await page.waitForFunction(()=>{
      const s=e.getState();return s.transport.position.frame===16800&&s.transport.wet.frame===24000;
    },{timeout:10000});
    await page.click("[data-common-position]");
    await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");await page.keyboard.type("0.4");await page.keyboard.press("Enter");
    await page.waitForFunction(()=>{
      const s=e.getState();return s.transport.position.frame===19200&&s.transport.wet.frame===19200;
    },{timeout:10000});
    const set=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    await set("[data-source-start]",.2);
    await page.waitForFunction(()=>e.getState().transport.source.start===9600);
    await set("[data-source-end]",.7);
    await page.waitForFunction(()=>e.getState().transport.source.end===33600);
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
