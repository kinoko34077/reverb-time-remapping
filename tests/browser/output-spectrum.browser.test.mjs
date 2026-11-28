import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("output spectrum follows the audible dry signal on a narrow viewport",async()=>{
  const port=18791,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.select("#source","sine");
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
      !document.querySelector("#play").disabled,{timeout:30000});
    const view=await page.evaluate(()=>({width:document.querySelector("#output-spectrum").clientWidth,
      label:document.querySelector("#output-spectrum").getAttribute("aria-label"),
      scrollWidth:document.documentElement.scrollWidth,innerWidth}));
    assert.ok(view.width>250,JSON.stringify(view));assert.ok(view.label.includes("安全段後"),JSON.stringify(view));
    assert.ok(view.scrollWidth<=view.innerWidth+1,JSON.stringify(view));
    await page.click("#play");
    await page.waitForFunction(()=>/最大成分 \d+ Hz/.test(document.querySelector("#output-spectrum-summary").textContent),{timeout:10000});
    const peak=await page.$eval("#output-spectrum-summary",element=>element.textContent);
    const hz=Number(peak.match(/最大成分 (\d+) Hz/)?.[1]);
    assert.ok(hz>=400&&hz<=480,{peak,hz});
    await page.click("#pause");
    await page.waitForFunction(()=>document.querySelector("#output-spectrum-summary").textContent.startsWith("停止 ·"));
    await page.$eval("#frequency",element=>{element.value="10000";element.dispatchEvent(new Event("change",{bubbles:true}));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("準備済み:"),{timeout:30000});
    await page.click("#play");
    await page.waitForFunction(()=>/最大成分 \d+\.\d+ kHz/.test(document.querySelector("#output-spectrum-summary").textContent),{timeout:10000});
    const highPeak=await page.$eval("#output-spectrum-summary",element=>element.textContent);
    const khz=Number(highPeak.match(/最大成分 (\d+\.\d+) kHz/)?.[1]);
    assert.ok(khz>=9.5&&khz<=10.5,{highPeak,khz});
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
