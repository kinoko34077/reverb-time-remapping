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
      // Observe the actual stereo safety-stage output, not an Analyser's
      // implicit mono downmix. Reuse ATF's pinned PCM capture processor.
      const create=AudioContext.prototype.createWaveShaper;
      AudioContext.prototype.createWaveShaper=function(){
        const node=create.call(this);window.__levelCeiling=node;return node;
      };
      const descriptor=Object.getOwnPropertyDescriptor(MessagePort.prototype,"onmessage");
      Object.defineProperty(MessagePort.prototype,"onmessage",{
        configurable:true,get(){return descriptor.get.call(this);},
        set(handler){
          if(typeof handler!=="function"){descriptor.set.call(this,handler);return;}
          descriptor.set.call(this,event=>{
            const m=event.data,measurement=window.__levelMeasurement;
            if(measurement&&m?.type==="render-applied"&&m.running&&m.rawPCM&&
               m.missingFramesInBlock===0&&Number.isFinite(m.outputFrame)&&
               Math.abs(m.sourceFrame-measurement.seekFrame)<=128&&!measurement.sourcePort){
              measurement.sourcePort=this;
              measurement.receipt={sourceFrame:m.sourceFrame,outputFrame:m.outputFrame,missingFramesInBlock:m.missingFramesInBlock};
              measurement.anchors.push({edge:"start",frame:m.outputFrame,sourceFrame:m.sourceFrame});
            }
            if(measurement&&measurement.sourcePort===this&&m?.type==="progress"&&m.running&&m.rawPCM&&
              m.sourceFrame>=measurement.seekFrame&&m.sourceFrame<=measurement.windowStart+44100+256){
              measurement.sourceMissingFrames=Math.max(measurement.sourceMissingFrames,m.missingFrames??0);
              if(m.speed===1&&m.sourceFrame<=measurement.windowStart&&Number.isFinite(m.outputTime))
                measurement.anchors.push({edge:"end",frame:Math.round(m.outputTime*measurement.rate),sourceFrame:m.sourceFrame});
            }
            handler.call(this,event);
          });
        }
      });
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
    // Calibration measures a one-second *stereo* window centered at 170s.
    // Observe precisely that source window, with a one-second preroll so
    // command receipts and convolution-history transitions do not bias RMS.
    const targetFrame=Math.round(170*44100),windowStart=targetFrame-22050,seekFrame=windowStart-44100;
    await page.evaluate(async()=>{
      const {observeStereoInterval,decodeClockedBlock,resolveClockedObservationStart,PCM_CLOCK_SCALE}=
        await import("/tests/helpers/pcm-observation.mjs");
      const {PREVIEW_PROTECTION}=await import("/src/output-protection.mjs");
      const ceiling=window.__levelCeiling,ctx=ceiling.context;
      await ctx.audioWorklet.addModule("/shared/atf/test-pcm-capture.worklet.js");
      const capture=new AudioWorkletNode(ctx,"audio-lab-test-pcm-capture",
        {channelCount:3,channelCountMode:"explicit",channelInterpretation:"discrete",outputChannelCount:[3]});
      const mute=ctx.createGain();mute.gain.value=0;
      const split=ctx.createChannelSplitter(2),merger=ctx.createChannelMerger(3);
      ceiling.connect(split);split.connect(merger,0,0);split.connect(merger,1,1);
      merger.connect(capture);capture.connect(mute);mute.connect(ctx.destination);
      // This native mono buffer is a measurement clock on a separate muted
      // channel. Its sample values are exact integers scaled by a power of
      // two. It never enters the stereo audition graph.
      const marker=ctx.createBuffer(1,ctx.sampleRate*17,ctx.sampleRate);
      const ticks=marker.getChannelData(0);
      for(let i=0;i<ticks.length;i++)ticks[i]=(i+1)/PCM_CLOCK_SCALE;
      window.__levelCapture={capture,mute,rate:ctx.sampleRate,protectionDelayFrames:Math.round(ctx.sampleRate*PREVIEW_PROTECTION.measuredLatencySeconds),
        startClock(m){
          const source=ctx.createBufferSource();source.buffer=marker;source.connect(merger,0,2);
          m.markerFrame=(Math.ceil(ctx.currentTime*ctx.sampleRate/128)+32)*128;
          m.markerSource=source;source.start(m.markerFrame/ctx.sampleRate);
        }};
      capture.port.onmessage=({data})=>{
        const m=window.__levelMeasurement;
        if(!m||m.done||m.error)return;
        // The two MessagePorts have independent delivery order. Correlate by
        // output frame, then finalize exactly once, without reprocessing a
        // partial result or overwriting its first failure.
        try{
          // Wait only for the marker to start, before playback is requested.
          // Once ready, every sample of every block must have a valid clock.
          if(!m.ready&&(!data.channels[2]?.length||data.channels[2].some(v=>v===0)))return;
          const block=decodeClockedBlock(data,m.markerFrame),prior=m.blocks.at(-1);
          if(prior&&block.reportedFrame<prior.reportedFrame)throw Error("reported capture clock moved backward");
          if(prior&&block.startFrame!==prior.startFrame+prior.channels[0].length)
            throw Error("noncontiguous native capture blocks");
          m.ready=true;m.blocks.push(block);
          if(m.blocks.length>4096)throw Error("capture observation budget exceeded");
          if(m.anchors.length<2)return;
          const options={rate:m.rate,sourceRate:44100,windowStart:m.windowStart,latency:m.protectionDelayFrames};
          if(m.start===null)m.start=resolveClockedObservationStart(m.blocks,m.anchors,options);
          if(m.start===null||block.startFrame+block.channels[0].length<m.start+m.rate)return;
          if(resolveClockedObservationStart(m.blocks,m.anchors,options)!==m.start)
            throw Error("source observation anchor changed");
          if(m.sourceMissingFrames!==0)throw Error("source PCM missing during observation");
          Object.assign(m,observeStereoInterval(m.blocks,m.start,m.rate),{done:true});
        }catch(error){
          m.error=error.message+"; receipt="+JSON.stringify(m.receipt)+
            "; sourceMissingFrames="+m.sourceMissingFrames;
        }
      };
    });
    async function seekReference(frame=targetFrame){
      // A calibration change (including a same-value native select event) can
      // still be preparing a route. Do not dispatch a synthetic change on a
      // disabled transport; that is not a permitted user action.
      await page.waitForFunction(()=>!document.querySelector("#seek").disabled&&
        !document.querySelector("#play").disabled,{timeout:15000});
      await page.$eval("#seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
        element.dispatchEvent(new Event("change"));},frame);
      await page.waitForFunction(frame=>Number(document.querySelector("#seek").value)===frame&&
        !document.querySelector("#play").disabled,{timeout:15000},frame);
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
      await seekReference(seekFrame);
      await page.evaluate(({seekFrame,windowStart})=>{
        const m=window.__levelMeasurement={seekFrame,windowStart,rate:window.__levelCapture.rate,
          protectionDelayFrames:window.__levelCapture.protectionDelayFrames,start:null,blocks:[],anchors:[],ready:false,
          frames:0,sum:0,peak:0,receipt:null,sourceMissingFrames:0,done:false,error:null};
        window.__levelCapture.startClock(m);
      },{seekFrame,windowStart});
      try{
        await page.waitForFunction(()=>window.__levelMeasurement.ready||window.__levelMeasurement.error,{timeout:5000});
        await page.evaluate(()=>{if(window.__levelMeasurement.error)throw Error(window.__levelMeasurement.error);});
        await page.click("#play");
        await page.waitForFunction(()=>window.__levelMeasurement?.done||window.__levelMeasurement?.error,{timeout:15000})
          .catch(async error=>{throw Error(error.message+" "+JSON.stringify(await page.evaluate(()=>{
            const {blocks,sourcePort,markerSource,...m}=window.__levelMeasurement;
            return {...m,blockCount:blocks.length,first:blocks[0]?.startFrame,last:blocks.at(-1)?.startFrame};
          })));});
        const observation=await page.evaluate(()=>{
          const m=window.__levelMeasurement;
          if(m.error)throw Error(m.error);
          return {rms:Math.sqrt(m.sum/(m.frames*2)),peak:m.peak,frames:m.frames,rate:m.rate,
            staleClockBlocks:m.blocks.filter(b=>b.startFrame!==b.reportedFrame).length,anchors:m.anchors.length};
        });
        assert.equal(observation.frames,observation.rate);
        await page.click("#pause");
        await page.waitForFunction(()=>document.querySelector("#status").textContent==="一時停止",{timeout:15000});
        return observation;
      }finally{
        await page.evaluate(()=>{
          const m=window.__levelMeasurement;m.done=true;
          m.markerSource.stop();m.markerSource.disconnect();
        });
      }
    }
    async function measurePreset(kind){
      if(await page.$eval("#ir",element=>element.value)!==kind){
        await page.select("#ir",kind);
        await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
          !document.querySelector("#play").disabled,{timeout:30000});
      }
      const gain=await page.$eval("#gain",element=>element.textContent);
      assert.match(gain,/1\.0000/,`${kind}: ${gain}`);
      await seekReference();
      await selectCalibration("natural");
      await page.select("#solo","dry");
      await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("適用:"),{timeout:15000});
      const dry=await capture();
      await page.select("#solo","wet");
      await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("適用:"),{timeout:15000});
      await selectCalibration("natural");
      const natural=await capture();
      await seekReference();
      await selectCalibration("compensated");
      assert.match(await page.$eval("#normal-calibration-applied",e=>e.textContent),/@ 170\.0秒/);
      const compensated=await capture();
      return {dry,natural,compensated};
    }

    const levels={dense:await measurePreset("dense"),bandDecay:await measurePreset("band-decay")};
    console.log("RTR_NATIVE_CLOCK_LEVELS",JSON.stringify(levels));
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
