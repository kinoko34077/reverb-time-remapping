import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("Dense and Band Decay remain audible in the three-minute MP3 progressive route",async()=>{
  const port=18774,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.evaluateOnNewDocument(()=>{
      const create=AudioContext.prototype.createWaveShaper;
      AudioContext.prototype.createWaveShaper=function(){
        const node=create.call(this),analyser=this.createAnalyser();analyser.fftSize=2048;
        node.connect(analyser);window.__progressiveIRLevel=analyser;return node;
      };
    });
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.click("#prepare");
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true",{timeout:30000});
    await page.evaluate(async()=>{
      const response=await fetch("/tests/fixtures/three-minute-stereo-44k.mp3");
      if(!response.ok)throw Error("synthetic MP3 fixture unavailable");
      const transfer=new DataTransfer();
      transfer.items.add(new File([await response.blob()],"three-minute-stereo-44k.mp3",{type:"audio/mpeg"}));
      const input=document.querySelector("#source-file");input.files=transfer.files;input.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>document.querySelector("#source").value==="file"&&
      document.querySelector("#status").textContent.startsWith("準備済み: 長尺逐次再生"),{timeout:30000});
    await page.select("#solo","wet");
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("適用:"),{timeout:15000});
    await page.click('[data-mode="normal"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed")==="true",
      {timeout:15000});
    await page.$eval("#seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},Math.round(170*44100));
    await page.waitForFunction(()=>Number(document.querySelector("#seek").value)>7_000_000&&
      !document.querySelector("#play").disabled,{timeout:15000});

    async function measurePreset(kind){
      if(await page.$eval("#ir",element=>element.value)!==kind){
        await page.select("#ir",kind);
        await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
          !document.querySelector("#play").disabled,{timeout:30000});
      }
      const gain=await page.$eval("#gain",element=>element.textContent);
      assert.match(gain,/0\.2500/,`${kind}: ${gain}`);
      await page.click("#play");
      await page.waitForFunction(()=>document.querySelector("#status").textContent==="再生要求を受理",{timeout:15000});
      await page.waitForFunction(()=>{
        const analyser=window.__progressiveIRLevel;if(!analyser)return false;
        const samples=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(samples);
        const rms=Math.sqrt(samples.reduce((sum,value)=>sum+value*value,0)/samples.length);
        return samples.every(Number.isFinite)&&Math.max(...samples.map(Math.abs))<=.90001&&rms>.005;
      },{timeout:15000}).catch(async error=>{
        const observation=await page.evaluate(()=>{
          const analyser=window.__progressiveIRLevel,samples=new Float32Array(analyser.fftSize);
          analyser.getFloatTimeDomainData(samples);
          return {rms:Math.sqrt(samples.reduce((sum,value)=>sum+value*value,0)/samples.length),
            peak:Math.max(...samples.map(Math.abs)),status:document.querySelector("#status").textContent};
        });
        throw Error(`${error.message}; ${kind} output=${JSON.stringify(observation)}`);
      });
      const observation=await page.evaluate(()=>{
        const samples=new Float32Array(window.__progressiveIRLevel.fftSize);
        window.__progressiveIRLevel.getFloatTimeDomainData(samples);
        return {rms:Math.sqrt(samples.reduce((sum,value)=>sum+value*value,0)/samples.length),
          peak:Math.max(...samples.map(Math.abs))};
      });
      await page.click("#pause");
      await page.waitForFunction(()=>document.querySelector("#status").textContent==="一時停止",{timeout:15000});
      return observation;
    }

    const levels={dense:await measurePreset("dense"),bandDecay:await measurePreset("band-decay")};
    for(const [kind,level] of Object.entries(levels)){
      assert.ok(level.rms>.005,`${kind} RMS: ${JSON.stringify(level)}`);
      assert.ok(level.peak<=.90001,`${kind} peak: ${JSON.stringify(level)}`);
    }
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
