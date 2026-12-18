import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

// BB03 experiment, not a production limiter or fixed parameter specification.
// The native audio graph renders both the pre-guard and post-guard stereo
// signal. Measure native makeup gain and latency rather than assume unity.
test("BB03 compares native compression and current peak guard on real IR and stress PCM",async()=>{
  const port=18795,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage();
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto("http://127.0.0.1:"+port+"/app/"))?.ok();}catch{}
      if(!ready)await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(ready);
    const results=await page.evaluate(async()=>{
      const {makeSource,makeIR}=await import("/src/materials.mjs");
      const {createPreviewOutputProtection,createPreviewOutputStage}=await import("/src/output-protection.mjs");
      const {renderConvolution,alignPCM,mixAligned,previewGain}=await import("/src/convolution.mjs");
      const sr=48000,ceiling=.9,pad=Math.round(sr*.05);
      const presets=[
        {name:"unity-guard",gain:1},
        {name:"native-3",gain:1,threshold:-3,knee:0,ratio:12,attack:.003,release:.12},
        {name:"native-6",gain:1,threshold:-6,knee:0,ratio:20,attack:.001,release:.12},
        {name:"native-9",gain:1,threshold:-9,knee:3,ratio:20,attack:.003,release:.2},
        {name:"selected-production",gain:1,production:true}
      ];
      const round=x=>Number(x.toFixed(7));
      async function render(channels,preset,trim=1){
        const n=channels[0].length,ctx=new OfflineAudioContext(4,n+pad,sr);
        const input=ctx.createBuffer(2,n,sr);
        channels.forEach((c,i)=>input.copyToChannel(c,i));
        const source=ctx.createBufferSource();source.buffer=input;
        const gain=ctx.createGain();gain.gain.value=preset.gain??1;source.connect(gain);
        if(preset.production){
          const protection=createPreviewOutputProtection(ctx),pre=ctx.createChannelSplitter(2),post=ctx.createChannelSplitter(2),merge=ctx.createChannelMerger(4);
          gain.connect(protection.input);protection.preGuard.connect(pre);protection.output.connect(post);
          for(let i=0;i<2;i++){pre.connect(merge,i,i);post.connect(merge,i,i+2);}
          merge.connect(ctx.destination);source.start();
          const output=await ctx.startRendering();
          protection.dispose();
          return Array.from({length:4},(_,i)=>Float32Array.from(output.getChannelData(i)));
        }
        let end=gain;
        if(preset.threshold!==undefined){
          const comp=ctx.createDynamicsCompressor();
          for(const key of ["threshold","knee","ratio","attack","release"])comp[key].value=preset[key];
          gain.connect(comp);end=comp;
        }
        const makeup=ctx.createGain();makeup.gain.value=trim;end.connect(makeup);end=makeup;
        const guard=ctx.createWaveShaper();
        guard.curve=Float32Array.from({length:2049},(_,i)=>Math.max(-ceiling,Math.min(ceiling,i/1024-1)));
        const pre=ctx.createChannelSplitter(2),post=ctx.createChannelSplitter(2),merge=ctx.createChannelMerger(4);
        end.connect(pre);end.connect(guard);guard.connect(post);
        for(let i=0;i<2;i++){pre.connect(merge,i,i);post.connect(merge,i,i+2);}
        merge.connect(ctx.destination);source.start();
        const output=await ctx.startRendering();
        return Array.from({length:4},(_,i)=>Float32Array.from(output.getChannelData(i)));
      }
      function rms(channels,start,end){
        let sum=0;
        for(const ch of channels)for(let i=start;i<end;i++)sum+=ch[i]*ch[i];
        return Math.sqrt(sum/((end-start)*channels.length));
      }
      const tone=Float32Array.from({length:sr},(_,i)=>.05*Math.sin(2*Math.PI*440*i/sr));
      const quiet=[tone,tone],quietRMS=rms(quiet,sr/4,sr*3/4);
      const impulse=new Float32Array(4096);impulse[256]=.05;
      const stress=Array.from({length:2},(_,c)=>Float32Array.from({length:sr*2},(_,i)=>{
        const t=i/sr,env=t<.25?.05:t<.85?1.6:t<1.15?.15:t<1.45?2.4:.05;
        return env*(c===0?1:.45)*Math.sin(2*Math.PI*(c===0?440:660)*t);
      }));
      const input=makeSource("chord",{seconds:1.5,sampleRate:sr});
      const fixtures=[{name:"overload",channels:stress,oldGain:.25}];
      const dryOnly=alignPCM(input,{start:0,end:input.channels[0].length,channelCount:2});
      fixtures.push({name:"dry",channels:dryOnly.channels,oldGain:.25});
      for(const name of ["dense","band-decay"]){
        const wet=await renderConvolution(input,makeIR(name,{seconds:.7,sampleRate:sr}));
        const end=wet.channels[0].length,dry=alignPCM(input,{start:0,end,channelCount:2});
        const mixed=mixAligned(dry,wet,.5);
        // The actual finite session considers reverse and other prepared
        // modes too; this narrower gain is a candidate observation, not a
        // reproduction of that session's full comparison-wide attenuation.
        const oldGain=previewGain([dry,wet],.25,ceiling).applied;
        fixtures.push({name:name+"-wet",channels:wet.channels,oldGain},
          {name:name+"-mix",channels:mixed.channels,oldGain});
      }
      const models=[];
      for(const preset of presets){
        const response=await render([impulse,impulse],preset);
        let peak=0,peakIndex=0;
        for(let i=0;i<response[0].length;i++)if(Math.abs(response[0][i])>peak){peak=Math.abs(response[0][i]);peakIndex=i;}
        const latency=peakIndex-256;
        const q=await render(quiet,preset);
        const quietGain=rms(q.slice(0,2),sr/4+latency,sr*3/4+latency)/quietRMS;
        models.push({preset,latency,quietGain,trim:preset.production?1:1/quietGain});
      }
      const observations=[];
      for(const fixture of fixtures){
        const candidates=[{preset:{name:"old-progressive",gain:.25},latency:0,quietGain:.25,trim:1},
          {preset:{name:"finite-peak-subset",gain:fixture.oldGain},latency:0,quietGain:fixture.oldGain,trim:1},...models];
        for(const model of candidates){
          const output=await render(fixture.channels,model.preset,model.trim);
          let rawPeak=0,prePeak=0,postPeak=0,guarded=0,total=0,nonfinite=0,guardError=0,rawEnergy=0,outEnergy=0;
          for(let c=0;c<2;c++)for(let i=0;i<fixture.channels[c].length;i++){
            const raw=fixture.channels[c][i],pre=output[c][i+model.latency],post=output[c+2][i+model.latency];
            if(![raw,pre,post].every(Number.isFinite)){nonfinite++;continue;}
            rawPeak=Math.max(rawPeak,Math.abs(raw));prePeak=Math.max(prePeak,Math.abs(pre));postPeak=Math.max(postPeak,Math.abs(post));
            if(Math.abs(pre)>ceiling+1e-6)guarded++;
            guardError+=(pre-post)**2;rawEnergy+=raw*raw;outEnergy+=post*post;total++;
          }
          observations.push({fixture:fixture.name,model:model.preset.name,rawPeak:round(rawPeak),prePeak:round(prePeak),postPeak:round(postPeak),
            guardedFraction:round(guarded/total),guardRmsError:round(Math.sqrt(guardError/total)),
            outputRmsRatio:round(Math.sqrt(outEnergy/rawEnergy)),nonfinite,total});
        }
      }
      // Multiple routes enter the same final protection, rather than
      // summing already-protected outputs. The sum must behave identically
      // to the same input through one route, including overload.
      async function renderShared(count){
        const n=stress[0].length,ctx=new OfflineAudioContext(2,n+pad,sr);
        const stage=createPreviewOutputStage(ctx);
        stage.setVolume(.8);
        for(let k=0;k<count;k++){
          const buffer=ctx.createBuffer(2,n,sr);
          stress.forEach((c,i)=>buffer.copyToChannel(Float32Array.from(c,v=>v/count),i));
          const source=ctx.createBufferSource();source.buffer=buffer;
          source.connect(stage.input);source.start();
        }
        const rendered=await ctx.startRendering();stage.dispose();
        return [rendered.getChannelData(0),rendered.getChannelData(1)];
      }
      const single=await renderShared(1),multiple=await renderShared(2);
      let peak=0,error=0,nonfinite=0;
      for(let c=0;c<2;c++)for(let i=0;i<single[c].length;i++){
        const a=single[c][i],b=multiple[c][i];
        if(!Number.isFinite(a)||!Number.isFinite(b)){nonfinite++;continue;}
        peak=Math.max(peak,Math.abs(b));error=Math.max(error,Math.abs(a-b));
      }
      const sharedStage={peak,error,nonfinite};
      return {models:models.map(m=>({name:m.preset.name,latencyFrames:m.latency,quietGain:round(m.quietGain),trim:round(m.trim)})),observations,sharedStage};
    });
    console.log("BB03 output protection evaluation",JSON.stringify(results));
    assert.ok(results.models.every(m=>Number.isFinite(m.quietGain)&&m.quietGain>0&&m.latencyFrames>=0));
    assert.ok(results.observations.every(o=>o.nonfinite===0&&o.total>0&&o.postPeak<=.90001));
    assert.equal(results.sharedStage.nonfinite,0);
    assert.ok(results.sharedStage.peak>.1&&results.sharedStage.peak<=.90001,JSON.stringify(results.sharedStage));
    assert.ok(results.sharedStage.error<=1e-6,JSON.stringify(results.sharedStage));
    const stress=results.observations.filter(o=>o.fixture==="overload");
    assert.ok(stress.find(o=>o.model==="unity-guard").guardedFraction>0,"overload actually exercises guard");
    assert.ok(stress.some(o=>o.model.startsWith("native-")&&o.guardedFraction<stress.find(v=>v.model==="unity-guard").guardedFraction),
      "at least one candidate reduces reliance on hard guard");
    const selected=results.models.find(m=>m.name==="selected-production");
    assert.ok(Math.abs(selected.quietGain-1)<.02,"native makeup compensation must preserve quiet gain");
    assert.equal(selected.latencyFrames,288,"measured Chromium 48 kHz delay");
    assert.equal(stress.find(o=>o.model==="selected-production").guardedFraction,0);
    for(const fixture of ["dry","dense-wet","dense-mix","band-decay-wet","band-decay-mix"]){
      const measured=results.observations.find(o=>o.fixture===fixture&&o.model==="selected-production");
      assert.ok(measured.outputRmsRatio>.97&&measured.outputRmsRatio<1.03,JSON.stringify(measured));
    }
  }finally{await cleanupTestProcesses(browser,[server]);}
});
