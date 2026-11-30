import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("Normal IR compensation matches Dense and Band Wet to the same Source passage",async()=>{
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
    await page.click("#detail-toggle");
    assert.equal(await page.$eval("#normal-calibration",el=>el.value),"natural");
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
    const targetFrame=Math.round(170*44100);
    async function seekReference(){
      // A calibration change (including a same-value native select event) can
      // still be preparing a route. Do not dispatch a synthetic change on a
      // disabled transport; that is not a permitted user action.
      await page.waitForFunction(()=>!document.querySelector("#seek").disabled&&
        !document.querySelector("#play").disabled,{timeout:15000});
      await page.$eval("#seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
        element.dispatchEvent(new Event("change"));},targetFrame);
      await page.waitForFunction(frame=>Number(document.querySelector("#seek").value)===frame&&
        !document.querySelector("#play").disabled,{timeout:15000},targetFrame);
    }
    async function selectCalibration(value){
      await page.select("#normal-calibration",value);
      await page.waitForFunction(value=>{
        const message=document.querySelector("#normal-calibration-applied").textContent;
        return !document.querySelector("#play").disabled&&
          document.querySelector("#normal-calibration").value===value&&
          (value==="natural"?message==="自然減衰 ×1":message.startsWith("原音RMS補正 ×"));
      },{timeout:15000},value);
    }
    async function capture(){
      await seekReference();
      await page.click("#play");
      await page.waitForFunction(()=>document.querySelector("#status").textContent==="再生要求を受理",{timeout:15000});
      const observation=await page.evaluate(async()=>{
        let sum=0,count=0,peak=0;
        const analyser=window.__progressiveIRLevel;
        for(let pass=0;pass<8;pass++){
          const samples=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(samples);
          for(const sample of samples){sum+=sample*sample;peak=Math.max(peak,Math.abs(sample));}
          count+=samples.length;await new Promise(resolve=>setTimeout(resolve,25));
        }
        return {rms:Math.sqrt(sum/count),peak};
      });
      await page.click("#pause");
      await page.waitForFunction(()=>document.querySelector("#status").textContent==="一時停止",{timeout:15000});
      return observation;
    }
    async function measurePreset(kind){
      if(await page.$eval("#ir",element=>element.value)!==kind){
        await page.select("#ir",kind);
        await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
          !document.querySelector("#play").disabled,{timeout:30000});
      }
      const gain=await page.$eval("#gain",element=>element.textContent);
      assert.match(gain,/0\.2500/,`${kind}: ${gain}`);
      await page.select("#solo","dry");
      await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("適用:"),{timeout:15000});
      const dry=await capture();
      await page.select("#solo","wet");
      await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("適用:"),{timeout:15000});
      await selectCalibration("natural");
      const natural=await capture();
      await selectCalibration("compensated");
      const compensated=await capture();
      return {dry,natural,compensated};
    }

    const levels={dense:await measurePreset("dense"),bandDecay:await measurePreset("band-decay")};
    for(const [kind,level] of Object.entries(levels)){
      const naturalError=Math.abs(Math.log(Math.max(1e-9,level.natural.rms)/Math.max(1e-9,level.dry.rms)));
      const compensatedError=Math.abs(Math.log(Math.max(1e-9,level.compensated.rms)/Math.max(1e-9,level.dry.rms)));
      assert.ok(level.dry.rms>0,`${kind} Dry RMS: ${JSON.stringify(level)}`);
      assert.ok(level.natural.rms>0,`${kind} natural Wet RMS: ${JSON.stringify(level)}`);
      assert.ok(compensatedError<=naturalError+.12,
        `${kind} compensation should improve or preserve same-passage level match: ${JSON.stringify({level,naturalError,compensatedError})}`);
      assert.ok(level.natural.peak<=.90001,`${kind} natural peak: ${JSON.stringify(level.natural)}`);
      assert.ok(level.compensated.peak<=.90001,`${kind} compensated peak: ${JSON.stringify(level.compensated)}`);
    }
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
