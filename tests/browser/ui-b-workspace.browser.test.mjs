import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B independent entry starts real playback, preserves state on detail toggle and fits narrow viewports",async()=>{
  const port=18789,windows=process.platform==="win32";
  const server=spawn(process.env.PYTHON_BIN||(windows?"C:/Users/kinok/AppData/Local/Programs/Python/Python310/python.exe":"python3"),["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||(windows?"C:/Program Files/Google/Chrome/Application/chrome.exe":"/usr/bin/google-chrome"),headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    let ready=false;
    for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto(`http://127.0.0.1:${port}/app-b/`))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.waitForFunction(()=>!document.querySelector("#play").disabled);
    // Invalid initial material must leave a usable retry path, without audio.
    await page.$eval("#frequency",e=>{e.value="0";});
    await page.click("#play");
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("更新できません")&&!document.querySelector("#play").disabled);
    await page.$eval("#frequency",e=>{e.value="440";});
    await page.click("#play");
    await page.waitForFunction(()=>document.querySelector("#transport-state").dataset.running==="true",{timeout:30000});
    await page.waitForFunction(()=>Number(document.querySelector("#seek").value)>0,{timeout:30000});
    await page.$eval("#wet-rail",e=>{e.value="37.5";e.dispatchEvent(new Event("input"));});
    assert.equal(await page.$eval("#wet",e=>Number(e.value)),37.5);
    const before=await page.evaluate(()=>[document.querySelector("#source").value,document.querySelector("#ir").value,document.querySelector("#wet").value]);
    await page.click("#detail-toggle");
    assert.equal(await page.$eval("#operation-detail",e=>e.hidden),false);
    await page.click("#detail-toggle");
    assert.equal(await page.$eval("#operation-detail",e=>e.hidden),true);
    assert.deepEqual(await page.evaluate(()=>[document.querySelector("#source").value,document.querySelector("#ir").value,document.querySelector("#wet").value]),before);
    await page.waitForFunction(()=>!document.querySelector("#ir-speed-hold").disabled);
    await page.click("#ir-speed-hold");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes(" / 0× / ")&&!document.querySelector("#ir-wave-panel").hidden,{timeout:30000});
    assert.equal(await page.$eval("#ir-spectral-speed",e=>e.value),"0");
    await page.waitForFunction(()=>!document.querySelector("#ir-speed-rail").disabled);
    await page.$eval("#ir-speed-rail",e=>{e.value="0.5";e.dispatchEvent(new Event("input"));});
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes(" / 0.5× / "));
    await page.click("#ir-speed-hold");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes(" / 0× / "));
    await page.waitForFunction(()=>!document.querySelector("#ir-speed-hold").disabled);
    await page.click("#ir-speed-hold");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes(" / 0.5× / "));
    await page.waitForFunction(()=>!document.querySelector("#ir-speed-wheel").disabled);
    await page.click("#ir-speed-wheel");
    assert.equal(await page.$eval("#vr-wheel-overlay",e=>e.hidden),false);
    await page.click("[data-wheel-done]");
    assert.equal(await page.$eval("#ir-spectral-speed",e=>e.value),"0.5");
    await page.click("#ir-speed-wheel");
    await page.focus('[data-wheel-place="-1"]');
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes(" / 0.6× / "));
    await page.click(".vr-wheel-header [data-wheel-cancel]");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes(" / 0.5× / "));
    // Select a short repeat window, then move the entire frame interval.
    await page.$eval("#ir-spectral-range-start",e=>{e.value="100";e.dispatchEvent(new Event("change"));});
    await page.$eval("#ir-spectral-range-end",e=>{e.value="200";e.dispatchEvent(new Event("change"));});
    await page.select("#ir-spectral-boundary","repeat");
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes("100.000 – 200.000 ms"),{timeout:30000});
    await page.waitForFunction(()=>!document.querySelector("#ir-range-move").disabled);
    assert.equal(await page.$eval("#ir-spectral-start",e=>Number(e.value)),100);
    await page.$eval("#ir-range-move",e=>{e.value=String(Number(e.value)*3);e.dispatchEvent(new Event("input"));});
    await page.waitForFunction(()=>document.querySelector("#ir-spectral-applied").textContent.includes("300.000 – 400.000 ms"),{timeout:30000});
    assert.equal(await page.$eval("#ir-spectral-range-end",e=>Number(e.value)),400);
    assert.equal(await page.$eval("#ir-spectral-start",e=>Number(e.value)),300);
    // Strategy transitions use the same selection, not a cached unrelated IR.
    await page.waitForFunction(()=>!document.querySelector("#processing-strategy").disabled);
    await page.click("#detail-toggle");
    await page.select("#processing-strategy","raw");
    await page.waitForFunction(()=>document.querySelector("#operation-current").textContent==="IR抽出"&&document.querySelector("#window-range").textContent.includes("300.000 – 400.000 ms"));
    assert.equal(await page.$eval("#ir-window-start",e=>Number(e.value)),300);
    assert.equal(await page.$eval("#ir-window-length",e=>Number(e.value)),100);
    await page.waitForFunction(()=>!document.querySelector("#ir-range-move").disabled);
    await page.$eval("#ir-range-move",e=>{e.value=String(Number(e.value)*4/3);e.dispatchEvent(new Event("input"));});
    await page.waitForFunction(()=>document.querySelector("#window-range").textContent.includes("400.000 – 500.000 ms"));
    await page.waitForFunction(()=>!document.querySelector("#processing-strategy").disabled);
    await page.select("#processing-strategy","spectral");
    await page.waitForFunction(()=>document.querySelector("#operation-current").textContent==="現在入力へのIR再合成"&&document.querySelector("#ir-spectral-applied").textContent.includes("400.000 – 500.000 ms"));
    assert.equal(await page.$eval("#ir-spectral-start",e=>Number(e.value)),400);
    assert.equal(await page.$eval("#ir-spectral-speed",e=>Number(e.value)),0.5);
    await page.click("#detail-toggle");
    await page.waitForFunction(()=>["wave","ir-wave"].every(prefix=>{
      const e=document.getElementById(prefix+"-overview");
      return Number(e.dataset.overviewReadyBins)>0&&Number(e.dataset.overviewReadyBins)===Number(e.dataset.overviewBins);
    }));
    await page.waitForFunction(()=>!document.querySelector("#ir-wave-overview-viewport").hidden&&parseFloat(document.querySelector("#ir-wave-overview-viewport").style.width)>0);
    const beforeZoom=await page.$eval("#ir-wave-overview-viewport",e=>parseFloat(e.style.width));
    const beforeSpan=await page.$eval("#ir-wave-detail",e=>Number(e.dataset.spanFrames));
    await page.click("#ir-wave-zoom-in");
    await page.waitForFunction(before=>parseFloat(document.querySelector("#ir-wave-overview-viewport").style.width)<before,{},beforeZoom);
    assert.ok(await page.$eval("#ir-wave-detail",e=>Number(e.dataset.spanFrames))<beforeSpan);
    const irRangeBefore=await page.$eval("#ir-spectral-range-start",e=>e.value);
    assert.equal(Number(irRangeBefore),400);
    await page.click("#ir-wave-overview");
    await page.waitForFunction(()=>Number(document.querySelector("#ir-spectral-range-start").value)!==400);
    await page.waitForFunction(()=>!document.querySelector("#processing-strategy").disabled);
    await page.click("#detail-toggle");
    await page.select("#processing-target","wet");
    await page.waitForFunction(()=>!document.querySelector("#wet-wave-panel").hidden);
    await page.waitForFunction(()=>Number(document.querySelector("#wet-wave-overview").dataset.overviewReadyBins)>0);
    await page.waitForFunction(()=>!document.querySelector("#wet-range-end").disabled);
    // The common comparison interval includes negative reverse pre-roll.
    // Set BOTH endpoints: an end of +0.2s alone is not a 0.2s interval.
    const originalStart=await page.$eval("#wet-range-start",e=>Number(e.value));
    assert.ok(originalStart<0,"fixture includes signed comparison pre-roll");
    await page.$eval("#wet-range-start",e=>{e.value="0";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#wet-range-end").disabled);
    await page.$eval("#wet-range-end",e=>{e.value="0.2";e.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#wet-range-applied").textContent.includes("0.0000 – 0.2000 s")&&!document.querySelector("#wet-repeat").disabled);
    await page.click("#wet-repeat");
    await page.waitForFunction(()=>document.querySelector("#wet-range-applied").textContent.includes("反復中")&&!document.querySelector("#wet-range-move").disabled);
    // Use the rail's actual domain, not the possibly different common seek axis.
    const wetMove=await page.$eval("#wet-range-move",e=>({min:Number(e.min),max:Number(e.max),value:Number(e.value)}));
    assert.ok(wetMove.max>wetMove.min,JSON.stringify(wetMove));
    const requested=Math.round((wetMove.value+wetMove.max)/2);
    assert.ok(requested>0&&requested!==wetMove.value,JSON.stringify({requested,wetMove}));
    await page.$eval("#wet-range-move",(e,value)=>{e.value=String(value);e.dispatchEvent(new Event("input"));e.dispatchEvent(new Event("change"));},requested);
    await page.waitForFunction(()=>!document.querySelector("#processing-target").disabled);
    const wetApplied=await page.evaluate(()=>({
      status:document.querySelector("#status").textContent,
      rail:Number(document.querySelector("#wet-range-move").value),
      applied:document.querySelector("#wet-range-applied").textContent,
      start:Number(document.querySelector("#wet-range-start").value),
      end:Number(document.querySelector("#wet-range-end").value),
      max:Number(document.querySelector("#wet-range-move").max)
    }));
    assert.equal(wetApplied.rail,requested,JSON.stringify(wetApplied));
    assert.ok(wetApplied.start>0,JSON.stringify(wetApplied));
    assert.match(wetApplied.status,/Wet の反復区間を移動/);
    const wetBounds=await page.evaluate(()=>[Number(document.querySelector("#wet-range-start").value),Number(document.querySelector("#wet-range-end").value)]);
    assert.ok(Math.abs(wetBounds[1]-wetBounds[0]-.2)<.0001,JSON.stringify(wetBounds));
    await page.select("#processing-target","input");
    await page.waitForFunction(()=>!document.querySelector("#ir-wave-panel").hidden);
    await page.click("#detail-toggle");
    for(const [width,height] of [[1280,800],[390,844],[844,390]]){
      await page.setViewport({width,height});
      const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,visible:document.querySelector("#ir-wave-detail").getBoundingClientRect().width}));
      assert.ok(layout.scroll<=layout.width+1,JSON.stringify(layout));
      assert.ok(layout.visible>0,JSON.stringify(layout));
    }
    assert.deepEqual(errors,[]);
    await page.goto(`http://127.0.0.1:${port}/app-a/`);
    await page.waitForFunction(()=>!document.querySelector("#prepare").disabled);
    assert.equal(await page.$eval("#play",e=>e.disabled),true);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
