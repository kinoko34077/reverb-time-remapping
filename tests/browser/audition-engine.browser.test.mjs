import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("N1 headless engine loads real PCM, plays protected audio, seeks, mixes, stops and retains last-good",async()=>{
  const port=18789,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/README.md"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    const result=await page.evaluate(async()=>{
      const {createAuditionEngine}=await import("/src/audition/engine.mjs");
      const old=AudioContext.prototype.createWaveShaper;let tap;
      AudioContext.prototype.createWaveShaper=function(){const node=old.call(this);tap=this.createAnalyser();tap.fftSize=2048;node.connect(tap);return node;};
      const e=createAuditionEngine(),check=async p=>{const r=await p;if(r.status!=="accepted")throw Error(JSON.stringify(r));};
      try{
        await check(e.materials.selectSource({kind:"sine",params:{seconds:2,frequency:440}}));
        await check(e.materials.selectIR({kind:"delay",params:{seconds:.1}}));
        const t=e.getState().applied.timeline;
        await check(e.transport.seek({domain:"comparison",sampleRate:t.sampleRate,frame:12000}));
        await check(e.transport.play());await new Promise(r=>setTimeout(r,140));
        const pcm=new Float32Array(tap.fftSize);tap.getFloatTimeDomainData(pcm);
        const peak=Math.max(...pcm.map(Math.abs)),before=e.getState().transport.position.frame;
        await check(e.mix.setWet(.7));
        const wave=await e.analysis.readWave({series:"source",start:1000,frames:256});
        const spec=await e.analysis.readSpectrum({series:"source",centerFrame:12000,fftFrames:2048});
        const failed=await e.materials.selectSource({kind:"sine",params:{frequency:-1}});
        const retained=e.getState().applied.materials.source.params.frequency;
        await check(e.transport.stop());
        return {peak,before,mix:e.getState().applied.mix.wet,wave:wave.data?.channels[0].length,
          spec:spec.data?.db.length,failed:failed.status,retained,running:e.getState().transport.running,frame:e.getState().transport.position.frame};
      }finally{await e.dispose();AudioContext.prototype.createWaveShaper=old;}
    });
    assert.ok(result.peak>.01&&result.peak<=.901,JSON.stringify(result));
    assert.ok(result.before>12000,JSON.stringify(result));assert.equal(result.mix,.7);
    assert.equal(result.wave,256);assert.equal(result.spec,1025);assert.equal(result.failed,"failed");
    assert.equal(result.retained,440);assert.equal(result.running,false);assert.equal(result.frame,0);assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
