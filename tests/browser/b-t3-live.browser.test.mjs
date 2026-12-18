import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";
test("B actual entry T3 live retains a contribution across hold, reverse, pause and input stop",async()=>{
  const port=18797,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.evaluateOnNewDocument(()=>{const Native=window.AudioContext;window.guardCount=0;const create=Native.prototype.createWaveShaper;Native.prototype.createWaveShaper=function(){window.guardCount++;return create.call(this);};window.AudioContext=class extends Native{constructor(options){super({...options,sampleRate:48000});}};});
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{window.e=(await import("/app-b/main.mjs")).engine;});
    await page.select("[data-source]","sine");await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    await page.select("[data-reverb-target]","contribution");
    await page.waitForFunction(()=>e.getState().error?.scope==="preparation");
    assert.match(await page.evaluate(()=>e.getState().error.reason),/event budget/);
    assert.equal(await page.evaluate(()=>e.getState().applied.materials.strategy),"normal");
    await page.select("[data-source]","impulse");await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="impulse"&&!e.getState().error);
    await page.$eval("[data-ir-file]",el=>{
      const sr=48000,n=sr*2,b=new ArrayBuffer(44+n*4),d=new DataView(b);
      const str=(at,s)=>{for(let i=0;i<s.length;i++)d.setUint8(at+i,s.charCodeAt(i));};
      str(0,"RIFF");d.setUint32(4,b.byteLength-8,true);str(8,"WAVE");str(12,"fmt ");
      d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,2,true);
      d.setUint32(24,sr,true);d.setUint32(28,sr*4,true);d.setUint16(32,4,true);d.setUint16(34,16,true);
      str(36,"data");d.setUint32(40,n*4,true);
      for(let i=0;i<n;i++){d.setInt16(44+4*i,Math.round(.25*32767*Math.sin(2*Math.PI*750*i/sr)),true);d.setInt16(46+4*i,Math.round(.22*32767*Math.sin(2*Math.PI*1125*i/sr+.3)),true);}
      const dt=new DataTransfer();dt.items.add(new File([b],"tone-ir.wav",{type:"audio/wav"}));el.files=dt.files;el.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>e.getState().applied?.materials.ir.name==="tone-ir.wav",{timeout:30000});
    await page.select("[data-reverb-target]","contribution");
    await page.waitForFunction(()=>e.capabilities().integrated,{timeout:30000});
    assert.equal(await page.evaluate(()=>e.analysis.describe("wet")),null);
    await page.waitForFunction(()=>document.querySelector("[data-ir-wave] [data-position]").hidden);
    await page.$eval(".spectrogram",el=>el.open=true);
    await page.select("[data-spectrogram-series]","ir");
    await page.waitForFunction(()=>document.querySelector("[data-spectrogram]").dataset.analysis==="ready");
    assert.equal(await page.$eval("[data-spectrogram]",el=>Object.hasOwn(el.dataset,"appliedFrame")),false);
    assert.equal(await page.$eval("[data-ir-wave] [data-detail-position]",el=>el.hidden&&!Object.hasOwn(el.dataset,"frame")),true);
    assert.equal(await page.$eval("[data-reference]",el=>el.value),"");
    await page.$eval(".spectrogram",el=>el.open=false);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.integrated?.age>=4096);
    await page.click('[data-action="freeze"]');
    await page.waitForFunction(()=>e.getState().transport.integrated?.rate===0);
    await page.waitForFunction(()=>e.analysis.readBranches().status==="accepted");
    const capture=()=>page.evaluate(()=>{
      const t=e.getState().transport.integrated,r=e.analysis.readBranches({spectrum:true}),o=e.analysis.readOutput();
      return {t,dry:r.data?.dry.levels,wet:r.data?.wet.levels,spectrum:r.data?.wet.spectrum,output:o.data?.levels};
    });
    const before=await capture();
    await page.click('[data-action="excitation"]');
    await page.waitForFunction(()=>e.getState().transport.excitation.enabled===false);
    await new Promise(r=>setTimeout(r,220));
    const held=await capture();
    assert.equal(held.t.age,before.t.age);assert.equal(held.t.retainedEvents,1);
    assert.ok(held.t.outputFrames>before.t.outputFrames&&held.dry.every(c=>c.rms<.002)&&held.wet.every(c=>c.rms>.02),JSON.stringify({before:before.t,held:held.t,dry:held.dry,wet:held.wet}));
    assert.ok(held.output.every(c=>c.peak<=.901&&c.rms>.01));
    await page.click('[data-action="pause"]');await page.waitForFunction(()=>!e.getState().transport.running);
    const paused=await page.evaluate(()=>e.getState().transport.integrated);
    await new Promise(r=>setTimeout(r,130));
    assert.deepEqual(await page.evaluate(()=>e.getState().transport.integrated),paused);
    await page.click('[data-action="play"]');await page.waitForFunction(()=>e.getState().transport.integrated.outputFrames>0&&e.getState().transport.running);
    assert.equal(await page.evaluate(()=>e.getState().transport.integrated.retainedEvents),1);
    await page.click('[data-action="reverse"]');await page.waitForFunction(()=>e.getState().transport.integrated.rate===-1);
    await page.waitForFunction(age=>e.getState().transport.integrated.age<age,{},held.t.age);
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>!e.getState().transport.running&&e.getState().transport.integrated.retainedEvents===0&&e.getState().transport.integrated.receivedFrames===0);
    assert.equal(await page.evaluate(()=>e.getState().transport.position.frame),0);
    await page.select("[data-reverb-target]","ir");await page.waitForFunction(()=>e.getState().applied.materials.strategy==="normal");
    assert.equal(await page.evaluate(()=>guardCount),1,"T3/IR switches retain a single final protection");
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
