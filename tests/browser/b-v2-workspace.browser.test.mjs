import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";
test("v2 independent workspace fixture uses engine state, actual source and IR waves, compact viewport",async()=>{
  const port=18790,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/tests/fixtures/b-workspace.html"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);await page.waitForFunction(()=>!!window.fixtureEngine);
    await page.click('[data-action="play"]');await page.waitForFunction(()=>fixtureEngine.getState().transport.running,{timeout:30000});
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!fixtureEngine.getState().transport.running);
    await page.waitForFunction(()=>Number(document.querySelector("[data-source-wave] [data-overview]").dataset.ready)>0&&Number(document.querySelector("[data-ir-wave] [data-overview]").dataset.ready)>0);
    await page.click('[data-action="window"]');await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.strategy==="ir-window",{timeout:30000});
    const range=await page.evaluate(()=>fixtureEngine.getState().applied.irRange);
    assert.ok(range.end>range.start);
    await page.$eval("[data-wet]",e=>{e.value="70";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>fixtureEngine.getState().applied.mix.wet===.7,{timeout:30000});
    const before=await page.evaluate(()=>fixtureEngine.getState().applied.revision);
    await page.click('[data-action="detail"]');assert.equal(await page.evaluate(()=>fixtureEngine.getState().applied.revision),before);
    for(const [width,height] of [[390,844],[1280,800],[844,390]]){
      await page.setViewport({width,height});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    await page.click('[data-action="stop"]');await page.waitForFunction(()=>fixtureEngine.getState().transport.position.frame===0);
    assert.deepEqual(errors,[]);await page.evaluate(async()=>{fixtureView.dispose();await fixtureEngine.dispose();});
  }finally{await cleanupTestProcesses(browser,[server]);}
});
