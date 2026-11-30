import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("three-minute stereo MP3 uses the bounded progressive Wet reader with PV playback",async()=>{
  const port=18774;
  const server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser,stage="browser startup";
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.evaluateOnNewDocument(()=>{
      const Worklet=window.AudioWorkletNode;
      window.__progressiveWetModes=[];
      window.AudioWorkletNode=new Proxy(Worklet,{construct(target,args){
        if(args[1]==="audio-lab-source-pcm")
          window.__progressiveWetModes.push(args[2]?.processorOptions?.processingMode);
        return Reflect.construct(target,args);
      }});
    });
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.click("#detail-toggle");
    stage="prepare generated source";
    await page.click("#prepare");
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("準備済み"),{timeout:30000});
    stage="import three-minute MP3";
    await page.evaluate(async()=>{
      const response=await fetch("/tests/fixtures/three-minute-stereo-44k.mp3");
      if(!response.ok)throw Error("synthetic MP3 fixture unavailable");
      const transfer=new DataTransfer();
      transfer.items.add(new File([await response.blob()],"three-minute-stereo-44k.mp3",{type:"audio/mpeg"}));
      const input=document.querySelector("#source-file");input.files=transfer.files;input.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>document.querySelector("#source").value==="file"&&
      document.querySelector("#status").textContent.startsWith("準備済み: 長尺逐次再生"),{timeout:30000});
    stage="verify progressive mode capabilities";
    const available=await page.evaluate(()=>Object.fromEntries(["wet-buffer","wet-spectral","reverse","ir-spectral"]
      .map(mode=>[mode,!document.querySelector(`[data-mode="${mode}"]`).disabled])));
    assert.deepEqual(available,{"wet-buffer":true,"wet-spectral":true,reverse:true,"ir-spectral":true});

    stage="select Wet Spectral";
    await page.click('[data-mode="wet-spectral"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="wet-spectral"]').getAttribute("aria-pressed")==="true",
      {timeout:30000}).catch(async error=>{throw Error(`${error.message}; status=${await page.$eval("#status",e=>e.textContent)}`);});
    await page.waitForFunction(()=>document.querySelector("#wet-wave-panel").hidden===false,{timeout:10000});
    stage="seek independent Source and Wet axes";
    await page.$eval("#source-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("change"));},
      Math.round(165*44100));
    await page.waitForFunction(()=>document.querySelector("#source-position").textContent.includes("165."),{timeout:30000});
    await page.$eval("#wet-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},Math.round(170*44100));
    await page.waitForFunction(()=>document.querySelector("#wet-position").textContent.includes("170."),{timeout:30000});
    assert.ok(await page.evaluate(()=>window.__progressiveWetModes.includes("pv")),
      JSON.stringify(await page.evaluate(()=>window.__progressiveWetModes)));
    stage="start PV playback";
    await page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:30000});
    await page.click("#play");
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="再生要求を受理"||
      document.querySelector("#status").textContent.startsWith("再生エラー"),{timeout:30000});
    await new Promise(resolve=>setTimeout(resolve,1200));
    const playing=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value),
      renderedFrames:Number(document.querySelector("#status").dataset.renderedFrames)}));
    assert.ok(playing.source>Math.round(165*44100),JSON.stringify(playing));
    assert.ok(playing.wet>Math.round(170*44100),JSON.stringify(playing));
    assert.ok(playing.renderedFrames>256,JSON.stringify(playing));

    stage="freeze Wet while Source continues";
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    await page.$eval("#wet-speed",element=>{element.value="0";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    const anchor=Number(await page.$eval("#wet-seek",element=>element.value));
    await new Promise(resolve=>setTimeout(resolve,700));
    const frozen=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value)}));
    assert.ok(frozen.source>playing.source,JSON.stringify({playing,frozen}));
    assert.ok(Math.abs(frozen.wet-anchor)<=1,JSON.stringify({anchor,frozen}));
    stage="negative predelay keeps Wet Spectral available on the signed output timeline";
    await page.$eval("#predelay",element=>{element.value="-20";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
      document.querySelector('[data-mode="wet-spectral"]').getAttribute("aria-pressed")==="true",{timeout:30000})
      .catch(async error=>{throw Error(`${error.message}; status=${await page.$eval("#status",e=>e.textContent)}`);});
    assert.equal(await page.$eval('[data-mode="dry"]',element=>element.getAttribute("aria-pressed")),"false");
    const signedStart=await page.evaluate(()=>({time:document.querySelector("#time").textContent,
      source:Number(document.querySelector("#source-seek").value),wet:Number(document.querySelector("#wet-seek").value),
      wetSpeed:Number(document.querySelector("#wet-speed").value)}));
    assert.ok(Number.parseFloat(signedStart.time)>160,JSON.stringify(signedStart));
    await new Promise(resolve=>setTimeout(resolve,1200));
    const negative=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value),
      renderedFrames:Number(document.querySelector("#status").dataset.renderedFrames)}));
    assert.ok(negative.source>signedStart.source,JSON.stringify({signedStart,negative}));
    assert.ok(Math.abs(negative.wet-signedStart.wet)<=1,JSON.stringify({signedStart,negative}));
    assert.ok(negative.renderedFrames>256,JSON.stringify(negative));
    stage="stop and collect browser errors";
    await page.click("#stop");
    assert.deepEqual(errors,[]);
  }catch(error){
    throw new Error(`${stage}: ${error.message}`);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
