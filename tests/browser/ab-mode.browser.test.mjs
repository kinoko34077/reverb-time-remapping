import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("A/B assignment reuses mode choice and switches without changing comparison settings",async()=>{
  const port=18768,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto("http://127.0.0.1:"+port+"/app/"))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready);
    await page.click("#detail-toggle");
    await page.select("#source","sine");await page.click("#prepare");
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&!document.querySelector("#play").disabled);
    assert.match(await page.$eval("#ab-state",element=>element.textContent),/A: Dry \/ B: Normal/);
    assert.equal(await page.$("#ab-a-mode"),null);
    assert.equal(await page.$("#ab-b-mode"),null);
    assert.equal(await page.$eval("#ab-listen-a",element=>getComputedStyle(element).visibility),"visible");
    assert.equal(await page.$eval("#ab-listen-b",element=>getComputedStyle(element).visibility),"visible");
    const mix=await page.$eval("#wet",element=>element.value);

    await page.click("#ab-listen-b");
    await page.waitForFunction(()=>document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed")==="true",{timeout:15000})
      .catch(async()=>{throw Error("A/B B switch did not apply: "+JSON.stringify(await page.evaluate(errors=>({pressed:document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed"),disabled:document.querySelector("#ab-listen-b").disabled,status:document.querySelector("#status").textContent,abOpen:document.querySelector(".ab-configuration").open,errors}),errors)));});
    assert.equal(await page.$eval("#ab-listen-b",element=>element.getAttribute("aria-pressed")),"true");
    assert.equal(await page.$eval("#wet",element=>element.value),mix);
    assert.equal(await page.$eval("#source",element=>element.value),"sine");

    await page.click("#play");
    await page.waitForFunction(()=>Number.parseFloat(document.querySelector("#time").textContent)>0.05);
    const beforeSwitch=await page.$eval("#time",element=>Number.parseFloat(element.textContent));
    await page.click("#ab-listen-a");
    await page.waitForFunction(()=>document.querySelector('[data-mode="dry"]').getAttribute("aria-pressed")==="true");
    await page.waitForFunction(previous=>Number.parseFloat(document.querySelector("#time").textContent)>previous,{timeout:3000},beforeSwitch);
    assert.equal(await page.$eval("#wet",element=>element.value),mix);
    assert.equal(await page.$eval("#source",element=>element.value),"sine");

    await page.click('[data-mode="reverse"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="reverse"]').getAttribute("aria-pressed")==="true");
    await page.waitForFunction(()=>!document.querySelector("#ab-assign-a").disabled);
    await page.click(".ab-configuration summary");
    await page.focus("#ab-assign-a");await page.keyboard.press("Enter");
    assert.match(await page.$eval("#ab-state",element=>element.textContent),/A: Reverse \/ B: Normal/);
    await page.click('[data-mode="normal"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed")==="true");
    await page.waitForFunction(()=>!document.querySelector("#ab-assign-a").disabled);
    await page.click("#ab-assign-a");
    assert.match(await page.$eval("#ab-state",element=>element.textContent),/A: Normal \/ B: Reverse/);
    await page.click("#ab-listen-b");
    await page.waitForFunction(()=>document.querySelector('[data-mode="reverse"]').getAttribute("aria-pressed")==="true");
    assert.equal(await page.$eval("#ab-listen-b",element=>element.getAttribute("aria-pressed")),"true");
    await page.focus("#ab-listen-a");await page.keyboard.press("Enter");
    await page.waitForFunction(()=>document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed")==="true");
    assert.equal(await page.$eval("#ab-listen-a",element=>element.getAttribute("aria-pressed")),"true");
    assert.equal(await page.$eval("#wet",element=>element.value),mix);
    assert.equal(await page.$eval("#source",element=>element.value),"sine");

    await page.click('[data-mode="ir-window"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="ir-window"]').getAttribute("aria-pressed")==="true");
    assert.equal(await page.$eval("#ab-listen-a",element=>element.getAttribute("aria-pressed")),"false");
    assert.equal(await page.$eval("#ab-listen-b",element=>element.getAttribute("aria-pressed")),"false");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.setViewport({width:1280,height:800});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
