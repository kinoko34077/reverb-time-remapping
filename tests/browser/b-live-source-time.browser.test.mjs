import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B normal IR manipulates the actual live source without constructing Wet PCM",async()=>{
  const port=18803,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{
      const create=AudioContext.prototype.createConvolver;window.convolvers=0;
      const offline=OfflineAudioContext.prototype.createConvolver;window.offlineConvolvers=0;
      OfflineAudioContext.prototype.createConvolver=function(){window.offlineConvolvers++;return offline.call(this);};
      AudioContext.prototype.createConvolver=function(){window.convolvers++;return create.call(this);};
    });
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.e=(await import("/app-b/main.mjs")).engine;});
    // B intentionally prepares only after a material selection or Play.
    await page.select("[data-source]","saw");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="saw"&&convolvers>0,{timeout:30000});
    const preparedCount=await page.evaluate(()=>convolvers);
    assert.equal(await page.evaluate(()=>offlineConvolvers),0,"normal preparation does not precompute Wet PCM");
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running,{timeout:30000});
    assert.equal(await page.evaluate(()=>convolvers),preparedCount,"first Play reuses the prepared live graph");
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    const reference=await page.evaluate(async()=>{
      const m=e.analysis.describe("wet"),frames=1024,start=-m.origin;
      const x=(await e.analysis.readWave({series:"source",start:0,frames})).data.channels;
      const h=(await e.analysis.readWave({series:"ir",start:0,frames})).data.channels;
      const y=(await e.analysis.readWave({series:"wet",start,frames})).data.channels;
      let error=0,peak=0;
      for(let c=0;c<y.length;c++)for(let n=0;n<frames;n++){
        let expected=0;for(let k=0;k<=n;k++)expected+=x[Math.min(c,x.length-1)][k]*h[Math.min(c,h.length-1)][n-k];
        error=Math.max(error,Math.abs(y[c][n]-expected));peak=Math.max(peak,Math.abs(expected));
      }
      return {error,peak,basis:m.basis,offlineConvolvers};
    });
    assert.equal(reference.basis,"material-reference");assert.ok(reference.offlineConvolvers>0);
    assert.ok(reference.error<=1e-6*Math.max(1,reference.peak),JSON.stringify(reference));
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    assert.equal(await page.evaluate(()=>e.getState().applied.materials.strategy),"normal");
    await page.waitForFunction(()=>!document.querySelector("[data-source-controls]").hidden);
    const set=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    const seekSeconds=async value=>{
      await page.click("[data-common-position]");await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");await page.keyboard.type(String(value));await page.keyboard.press("Enter");
    };
    await seekSeconds(.2);
    await page.waitForFunction(()=>e.getState().transport.source.frame===9600);
    await page.click('[data-action="source-start-here"]');
    await page.waitForFunction(()=>e.getState().transport.source.start===9600);
    await seekSeconds(.7);
    await page.waitForFunction(()=>e.getState().transport.source.frame===33600);
    await page.click('[data-action="source-end-here"]');
    await page.waitForFunction(()=>e.getState().transport.source.end===33600);
    assert.equal(await page.evaluate(()=>e.getState().transport.excitation.diverged),false,"non-repeating range edits must not alter normal source history");
    await page.select("[data-source-boundary]","repeat");
    await page.waitForFunction(()=>e.getState().transport.source.boundary==="repeat");
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running);
    const count=await page.evaluate(()=>convolvers);
    await set("[data-source-speed]",.5);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===.5&&e.getState().transport.running,{timeout:30000});
    await page.waitForFunction(()=>{
      const r=e.analysis.readBranches({spectrum:true});
      if(r.status!=="accepted")return false;
      const s=r.data.dry.spectrum;
      return s&&s.db[Math.round(440/s.binHz)]>s.db[Math.round(220/s.binHz)]+10&&r.data.wet.levels.some(c=>c.rms>.0001);
    },{timeout:30000});
    assert.equal(await page.evaluate(()=>convolvers),count,"source speed edit must not rebuild the current convolution graph");
    await set("[data-source-speed]",-.5);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===-.5&&e.getState().transport.running);
    await page.waitForFunction(()=>{const r=e.analysis.readBranches({spectrum:true});if(r.status!=="accepted")return false;const s=r.data.dry.spectrum;return s&&s.db[Math.round(440/s.binHz)]>s.db[Math.round(220/s.binHz)]+10&&r.data.wet.levels.some(c=>c.rms>.0001);},{timeout:30000});
    await set("[data-source-speed]",0);
    await page.waitForFunction(()=>e.getState().transport.source?.speed===0);
    const fixed=await page.evaluate(()=>e.getState().transport.source.frame);
    await page.evaluate(()=>new Promise(r=>setTimeout(r,150)));
    assert.equal(await page.evaluate(()=>e.getState().transport.source.frame),fixed);
    await page.waitForFunction(()=>{const r=e.analysis.readOutput();return r.status==="accepted"&&r.data.levels.some(c=>c.rms>.001);});
    await page.select("[data-source-boundary]","pingpong");
    await page.waitForFunction(()=>e.getState().transport.source.boundary==="pingpong");
    await set("[data-source-speed]",1);
    await page.waitForFunction(()=>e.getState().transport.source.speed===1&&e.getState().transport.source.returning,{timeout:30000});
    assert.equal(await page.evaluate(()=>convolvers),count);
    assert.equal(await page.evaluate(()=>e.getState().transport.excitation.diverged),true);
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!e.getState().transport.running);
    await page.click('[data-action="play"]');await page.waitForFunction(()=>e.getState().transport.running&&e.getState().transport.source.boundary==="pingpong");
    await page.click('[data-action="stop"]');await page.waitForFunction(()=>!e.getState().transport.running&&e.getState().transport.source.frame===9600);
    assert.equal(await page.evaluate(()=>e.getState().applied.materials.strategy),"normal");
    // IR replacement must not discard compatible source-axis settings.
    await page.select("[data-ir]","delay");
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.kind==="delay",{timeout:30000});
    const retained=await page.evaluate(()=>e.getState().transport.source);
    assert.equal(retained.boundary,"pingpong");assert.equal(retained.start,9600);assert.equal(retained.end,33600);
    await page.click('[data-action="save-a"]');
    await set("[data-source-speed]",0);
    await page.waitForFunction(()=>e.getState().transport.source.speed===0);
    await page.click('[data-action="recall-a"]');
    await page.waitForFunction(()=>e.getState().transport.source.speed===1&&e.getState().transport.source.boundary==="pingpong",{timeout:30000});
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
