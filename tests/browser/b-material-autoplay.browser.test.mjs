import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {resolve} from "node:path";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B can apply actual source and IR files before Play under normal autoplay policy",async()=>{
  const port=18801,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{
      window.resumeCalls=0;window.playClicked=false;
      document.addEventListener("click",e=>{if(e.target.closest('[data-action="play"]'))window.playClicked=true;},true);
      const resume=AudioContext.prototype.resume;
      AudioContext.prototype.resume=function(){
        window.resumeCalls++;
        if(!window.playClicked)throw Error("resume before explicit Play");
        return resume.call(this);
      };
      window.selectWav=(selector,name,frames)=>{
        const buffer=new ArrayBuffer(44+frames*2),d=new DataView(buffer),tag=(offset,s)=>{for(let i=0;i<s.length;i++)d.setUint8(offset+i,s.charCodeAt(i));};
        tag(0,"RIFF");d.setUint32(4,buffer.byteLength-8,true);tag(8,"WAVE");tag(12,"fmt ");d.setUint32(16,16,true);
        d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,48000,true);d.setUint32(28,96000,true);d.setUint16(32,2,true);d.setUint16(34,16,true);
        tag(36,"data");d.setUint32(40,frames*2,true);
        for(let i=0;i<frames;i++)d.setInt16(44+i*2,Math.round(10000*Math.sin(2*Math.PI*440*i/48000)),true);
        const input=document.querySelector(selector),dt=new DataTransfer();dt.items.add(new File([buffer],name,{type:"audio/wav"}));input.files=dt.files;input.dispatchEvent(new Event("change"));
      };
    });
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.fixtureEngine=(await import("/app-b/main.mjs")).engine;});
    await page.evaluate(()=>selectWav("[data-source-file]","original.wav",48000));
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.source.name==="original.wav",{timeout:30000});
    await page.evaluate(()=>selectWav("[data-ir-file]","response.wav",4800));
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.ir.name==="response.wav",{timeout:30000});
    // Hold one real WAV metadata read, so the visible Cancel operation can
    // be tested deterministically without relying on runner speed.
    const appliedBefore=await page.evaluate(()=>({state:fixtureEngine.getState(),series:fixtureEngine.analysis.describe("source")}));
    await page.evaluate(()=>{
      const read=Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer=function(){
        if(this.size!==12)return read.call(this);
        Blob.prototype.arrayBuffer=read;
        return new Promise(resolve=>{window.releaseMetadata=()=>resolve(read.call(this));});
      };
      selectWav("[data-source-file]","cancelled.wav",48000);
    });
    await page.waitForFunction(()=>window.releaseMetadata&&fixtureEngine.getState().pending.includes("preparation"));
    await page.click('[data-action="cancel-preparation"]');
    await page.evaluate(()=>window.releaseMetadata());
    await page.waitForFunction(()=>!fixtureEngine.getState().pending.includes("preparation"));
    const restored=await page.evaluate(()=>({state:fixtureEngine.getState(),series:fixtureEngine.analysis.describe("source")}));
    assert.equal(restored.state.requested.materials.source.name,"original.wav");
    assert.equal(restored.state.applied.revision,appliedBefore.state.applied.revision);
    assert.equal(restored.series.seriesRevision,appliedBefore.series.seriesRevision);
    assert.equal(restored.state.applied.materials.ir.name,"response.wav");
    const before=await page.evaluate(()=>({resumes:resumeCalls,state:fixtureEngine.getState(),series:fixtureEngine.analysis.describe("source")}));
    assert.equal(before.resumes,0);
    assert.equal(before.state.transport.running,false);
    assert.equal(before.series.frames,48000);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.running&&fixtureEngine.getState().transport.position.frame>4096,{timeout:30000});
    await page.waitForFunction(()=>{const r=fixtureEngine.analysis.readOutput();return r.status==="accepted"&&r.data.levels.some(c=>c.rms>.001);},{timeout:30000});
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});

test("B accepts the existing three-minute stereo MP3 as its first source before explicit Play",async()=>{
  const port=18804,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{
      window.resumeCalls=0;window.playClicked=false;
      document.addEventListener("click",e=>{if(e.target.closest('[data-action="play"]'))window.playClicked=true;},true);
      const resume=AudioContext.prototype.resume;
      AudioContext.prototype.resume=function(){
        window.resumeCalls++;
        if(!window.playClicked)throw Error("resume before explicit Play");
        return resume.call(this);
      };
    });
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.fixtureEngine=(await import("/app-b/main.mjs")).engine;});
    const [chooser]=await Promise.all([page.waitForFileChooser(),page.click('[data-action="choose-source"]')]);
    await chooser.accept([resolve("tests/fixtures/three-minute-stereo-44k.mp3")]);
    await page.waitForFunction(()=>fixtureEngine.getState().applied?.materials.source.name==="three-minute-stereo-44k.mp3",{timeout:30000});
    const before=await page.evaluate(()=>({resumes:resumeCalls,state:fixtureEngine.getState(),series:fixtureEngine.analysis.describe("source")}));
    assert.equal(before.resumes,0);
    assert.equal(before.state.transport.running,false);
    assert.equal(before.series.channels,2);
    assert.equal(before.series.sampleRate,44100);
    assert.ok(before.series.frames>=179.5*44100&&before.series.frames<181*44100);
    assert.ok(before.state.applied.timeline.length>=before.series.frames);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>fixtureEngine.getState().transport.running&&fixtureEngine.getState().transport.position.frame>4096,{timeout:30000});
    await page.waitForFunction(()=>{const r=fixtureEngine.analysis.readOutput();return r.status==="accepted"&&r.data.levels.some(c=>c.rms>.001);},{timeout:30000});
    const seek=await page.evaluate(()=>fixtureEngine.transport.seek({domain:"source",frame:170*44100,sampleRate:44100}));
    assert.equal(seek.status,"accepted");
    await page.waitForFunction(()=>{
      const s=fixtureEngine.getState(),r=fixtureEngine.analysis.readOutput();
      return s.transport.running&&s.transport.position.frame>=170*44100&&r.status==="accepted"&&r.data.levels.some(c=>c.rms>.001);
    },{timeout:30000});
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
