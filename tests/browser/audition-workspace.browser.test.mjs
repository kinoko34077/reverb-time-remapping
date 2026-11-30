import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("audition workspace keeps mode choice readable and places controls with the waveform",async()=>{
  const port=18775,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(ready,"test HTTP server unavailable");

    const measure=()=>page.evaluate(()=>{
      const rect=selector=>{
        const r=document.querySelector(selector).getBoundingClientRect();
        return {x:r.x,y:r.y,width:r.width,height:r.height};
      };
      const modes=[...document.querySelectorAll("[data-mode]")].filter(button=>button.getBoundingClientRect().width>0).map(button=>{
        const r=button.getBoundingClientRect();
        return {label:button.textContent.trim(),x:r.x,y:r.y,width:r.width,height:r.height,
          writingMode:getComputedStyle(button).writingMode};
      });
      return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,modes,
        basic:["#bypass","#normal-reverb","#ir-speed-reverse","#ir-speed-hold","#ir-speed-forward"].map(rect),
        detail:document.querySelector("#detail-toggle").getAttribute("aria-expanded"),
        prepare:rect("#prepare"),play:rect("#play"),wave:rect("#source-wave-panel"),
        abButtons:["#ab-listen-a","#ab-listen-b"].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}}),
        workspaceColumns:getComputedStyle(document.querySelector(".player-workspace")).gridTemplateColumns,
        advancedOpen:document.querySelector(".advanced-settings").open,
        abOpen:document.querySelector(".ab-configuration").open};
    });

    await page.setViewport({width:320,height:700,isMobile:true,hasTouch:true});
    const narrow=await measure();
    assert.equal(narrow.detail,"false");assert.equal(narrow.modes.length,0);
    assert.ok(narrow.basic.every(button=>button.width>=112&&button.height>=44),JSON.stringify(narrow.basic));
    assert.ok(narrow.abButtons.every(button=>button.width>=112&&button.height>=44),JSON.stringify(narrow.abButtons));
    assert.ok(new Set(narrow.basic.map(button=>Math.round(button.x))).size>=2,JSON.stringify(narrow.basic));
    assert.ok(narrow.scrollWidth<=320,JSON.stringify(narrow));
    assert.ok(narrow.prepare.y<narrow.basic[0].y&&narrow.basic[0].y<narrow.play.y&&narrow.play.y<narrow.wave.y,JSON.stringify(narrow));
    assert.equal(narrow.advancedOpen,false);
    assert.equal(narrow.abOpen,false);

    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    const phone=await measure();
    assert.ok(phone.scrollWidth<=390,JSON.stringify(phone));
    assert.equal(phone.modes.length,0);
    assert.ok(phone.basic.every(button=>button.width>=112&&button.height>=44),JSON.stringify(phone.basic));
    assert.ok(phone.abButtons.every(button=>button.width>=112&&button.height>=44),JSON.stringify(phone.abButtons));
    assert.ok(phone.workspaceColumns.trim().split(/\s+/).length>=2,JSON.stringify(phone));
    assert.ok(Math.abs(phone.play.y-phone.wave.y)<24,JSON.stringify(phone));

    await page.click("#detail-toggle");
    const detail=await measure();
    assert.equal(detail.detail,"true");assert.equal(detail.modes.length,7);
    assert.ok(detail.modes.every(mode=>mode.width>=112&&mode.height>=44&&mode.height<=72&&mode.writingMode==="horizontal-tb"),JSON.stringify(detail));
    assert.ok(detail.scrollWidth<=390,JSON.stringify(detail));
    await page.click(".advanced-settings summary");
    await page.click(".ab-configuration summary");
    assert.equal(await page.$eval(".advanced-settings",element=>element.open),true);
    assert.equal(await page.$eval(".ab-configuration",element=>element.open),true);
    assert.equal(await page.$eval("#ab-listen-a",element=>getComputedStyle(element).visibility),"visible");
    assert.equal(await page.$eval("#ab-listen-b",element=>getComputedStyle(element).visibility),"visible");
    assert.equal(await page.$eval("#ab-assign-a",element=>getComputedStyle(element).visibility),"visible");

    await page.setViewport({width:1280,height:800});
    const desktop=await measure();
    assert.ok(desktop.scrollWidth<=1280,JSON.stringify(desktop));
    assert.ok(desktop.workspaceColumns.trim().split(/\s+/).length>=2,JSON.stringify(desktop));
    assert.ok(Math.abs(desktop.play.y-desktop.wave.y)<24,JSON.stringify(desktop));
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
