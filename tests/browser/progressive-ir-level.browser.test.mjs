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
               Math.abs(m.sourceFrame-measurement.seekFrame)<=128&&measurement.start===null){
              measurement.start=m.outputFrame+Math.round((measurement.windowStart-m.sourceFrame)*measurement.rate/44100)+measurement.protectionDelayFrames;
              measurement.receipt={sourceFrame:m.sourceFrame,outputFrame:m.outputFrame,missingFramesInBlock:m.missingFramesInBlock};
            }
            if(measurement&&m?.type==="progress"&&m.running&&m.rawPCM&&
              m.sourceFrame>=measurement.seekFrame&&m.sourceFrame<=measurement.windowStart+44100+256)
              measurement.sourceMissingFrames=Math.max(measurement.sourceMissingFrames,m.missingFrames??0);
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
      const {observeStereoInterval}=await import("/tests/helpers/pcm-observation.mjs");
      const {PREVIEW_PROTECTION}=await import("/src/output-protection.mjs");
      const ceiling=window.__levelCeiling,ctx=ceiling.context;
      // Temporary diagnosis only: instrument the pinned capture module's
      // message metadata, without changing PCM, render calls or its graph.
      const original=await (await fetch("/shared/atf/test-pcm-capture.worklet.js")).text();
      const marker="this.port.postMessage({startFrame:currentFrame,channels},";
      if(original.split(marker).length!==2)throw Error("capture diagnostic source changed");
      const traced=original.replace(marker,
        "this.port.postMessage({startFrame:currentFrame,channels,sequence:(this.captureSequence=(this.captureSequence??0)+1),workletTime:currentTime},");
      const url=URL.createObjectURL(new Blob([traced],{type:"text/javascript"}));
      try{await ctx.audioWorklet.addModule(url);}finally{URL.revokeObjectURL(url);}
      // Independent sample oracle: the source contains a unique, exactly
      // representable value for every sample. A reported timestamp alone
      // cannot prove that the samples in the graph are continuous.
      const oracleFrames=ctx.sampleRate*2;
      const oracleBuffer=ctx.createBuffer(2,oracleFrames,ctx.sampleRate);
      for(let i=0;i<oracleFrames;i++){
        oracleBuffer.getChannelData(0)[i]=.25+i/1048576;
        oracleBuffer.getChannelData(1)[i]=-.25-i/1048576;
      }
      const oracleSource=ctx.createBufferSource();
      oracleSource.buffer=oracleBuffer;
      const oracleCapture=new AudioWorkletNode(ctx,"audio-lab-test-pcm-capture",
        {channelCount:2,channelCountMode:"explicit",outputChannelCount:[2]});
      const oracleMute=ctx.createGain();oracleMute.gain.value=0;
      oracleSource.connect(oracleCapture);oracleCapture.connect(oracleMute);oracleMute.connect(ctx.destination);
      const oracleBlocks=[];
      let oracleFirst=null,oracleEnd=null,oracleCount=0;
      const plannedFrame=(Math.ceil(ctx.currentTime*ctx.sampleRate/128)+32)*128;
      try{
        const proof=await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error("sample oracle timeout")),10000);
          function fail(error){clearTimeout(timer);reject(error);}
          oracleCapture.port.onmessage=({data:b})=>{
            try{
              if(b.channels.length!==2||b.channels[0].length!==b.channels[1].length)
                throw Error("sample oracle stereo block invalid");
              const previous=oracleBlocks.at(-1);
              if(previous&&b.sequence!==previous.sequence+1)throw Error("sample oracle message gap");
              oracleBlocks.push({sequence:b.sequence,frame:b.startFrame,frames:b.channels[0].length});
              for(let i=0;i<b.channels[0].length;i++){
                const l=b.channels[0][i],r=b.channels[1][i];
                if(l===0&&r===0){
                  if(oracleFirst&&!oracleEnd){
                    if(oracleCount!==oracleFrames)throw Error("sample oracle premature silence at "+oracleCount);
                    oracleEnd={sequence:b.sequence,frame:b.startFrame,offset:i};
                  }
                  continue;
                }
                if(oracleEnd||oracleCount>=oracleFrames||
                  l!==oracleBuffer.getChannelData(0)[oracleCount]||
                  r!==oracleBuffer.getChannelData(1)[oracleCount])
                  throw Error("sample oracle PCM discontinuity at "+oracleCount+
                    " sequence "+b.sequence+" frame "+b.startFrame+" values "+l+","+r);
                if(!oracleFirst)oracleFirst={sequence:b.sequence,frame:b.startFrame,offset:i};
                oracleCount++;
              }
              if(!oracleEnd)return;
              clearTimeout(timer);
              // Derive each block start from known scheduled sample zero and
              // delivered sample counts, then compare its reported clock.
              const firstIndex=oracleBlocks.findIndex(x=>x.sequence===oracleFirst.sequence);
              let inferred=plannedFrame-oracleFirst.offset;
              const anomalies=[];
              for(const block of oracleBlocks.slice(firstIndex)){
                if(block.frame!==inferred&&anomalies.length<24)
                  anomalies.push({...block,inferred,delta:block.frame-inferred});
                inferred+=block.frames;
              }
              resolve({plannedFrame,oracleFirst,oracleEnd,oracleCount,
                firstBlock:oracleBlocks[firstIndex],lastBlock:oracleBlocks.at(-1),anomalies,
                totalBlocks:oracleBlocks.length});
            }catch(error){fail(error);}
          };
          oracleSource.start(plannedFrame/ctx.sampleRate);
          ctx.resume().catch(fail);
        });
        console.log("RTR_PCM_SAMPLE_ORACLE",JSON.stringify(proof));
        window.__levelOracle=proof;
      }finally{
        oracleCapture.port.onmessage=null;
        oracleSource.disconnect();oracleCapture.disconnect();oracleMute.disconnect();
      }
      const capture=new AudioWorkletNode(ctx,"audio-lab-test-pcm-capture",
        {channelCount:2,channelCountMode:"explicit",outputChannelCount:[2]});
      const mute=ctx.createGain();mute.gain.value=0;
      ceiling.connect(capture);capture.connect(mute);mute.connect(ctx.destination);
      window.__levelCapture={capture,mute,rate:ctx.sampleRate,protectionDelayFrames:Math.round(ctx.sampleRate*PREVIEW_PROTECTION.measuredLatencySeconds)};
      capture.port.onmessage=({data})=>{
        const m=window.__levelMeasurement;
        if(!m||m.done||m.error)return;
        // The two MessagePorts have independent delivery order. Correlate by
        // output frame, then finalize exactly once, without reprocessing a
        // partial result or overwriting its first failure.
        m.blocks.push({...data,receivedAt:performance.now(),contextTime:ctx.currentTime,contextState:ctx.state});
        if(m.blocks.length>4096){m.error="capture observation budget exceeded";return;}
        if(m.start===null)return;
        const last=m.blocks.at(-1);
        if(last.startFrame+(last.channels[0]?.length??0)<m.start+m.rate)return;
        try{
          Object.assign(m,observeStereoInterval(m.blocks,m.start,m.rate),{done:true});
        }catch(error){
          const seen=new Map(),duplicates=[],sequenceDiscontinuities=[];
          const summarize=b=>({frame:b.startFrame,sequence:b.sequence,workletTime:b.workletTime,
            receivedAt:b.receivedAt,contextTime:b.contextTime,contextState:b.contextState,
            frames:b.channels[0]?.length??0});
          for(let i=0;i<m.blocks.length;i++){
            const b=m.blocks[i],p=m.blocks[i-1],prior=seen.get(b.startFrame);
            if(p&&b.sequence!==p.sequence+1&&sequenceDiscontinuities.length<8)
              sequenceDiscontinuities.push([summarize(p),summarize(b)]);
            if(prior&&duplicates.length<8){
              const samePCM=prior.channels.length===b.channels.length&&prior.channels.every((c,ch)=>
                c.length===b.channels[ch].length&&c.every((v,j)=>Object.is(v,b.channels[ch][j])));
              const neighbors=m.blocks.slice(Math.max(0,i-2),i+3).map(summarize);
              duplicates.push({first:summarize(prior),second:summarize(b),samePCM,neighbors});
            }
            seen.set(b.startFrame,b);
          }
          m.error=error.message+"; receipt="+JSON.stringify(m.receipt)+
            "; sourceMissingFrames="+m.sourceMissingFrames+"; captureTrace="+
            JSON.stringify({duplicates,sequenceDiscontinuities,first:summarize(m.blocks[0]),
              last:summarize(m.blocks.at(-1)),rate:ctx.sampleRate,contextState:ctx.state});
        }
      };
    });
    const oracleProof=await page.evaluate(()=>window.__levelOracle);
    console.log("RTR_PCM_SAMPLE_ORACLE",JSON.stringify(oracleProof));
    assert.equal(oracleProof.oracleCount,await page.evaluate(()=>window.__levelCapture.rate*2));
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
        window.__levelMeasurement={seekFrame,windowStart,rate:window.__levelCapture.rate,protectionDelayFrames:window.__levelCapture.protectionDelayFrames,start:null,blocks:[],frames:0,sum:0,peak:0,receipt:null,sourceMissingFrames:0,done:false,error:null};
      },{seekFrame,windowStart});
      await page.click("#play");
      await page.waitForFunction(()=>window.__levelMeasurement?.done||window.__levelMeasurement?.error,{timeout:15000})
        .catch(async error=>{throw Error(error.message+" "+JSON.stringify(await page.evaluate(()=>{const {blocks,...m}=window.__levelMeasurement;return {...m,blockCount:blocks.length,first:blocks[0]?.startFrame,last:blocks.at(-1)?.startFrame};})));});
      const observation=await page.evaluate(()=>{
        const m=window.__levelMeasurement;
        if(m.error)throw Error(m.error);
        return {rms:Math.sqrt(m.sum/(m.frames*2)),peak:m.peak,frames:m.frames,rate:m.rate,firstSequence:m.blocks[0]?.sequence,lastSequence:m.blocks.at(-1)?.sequence};
      });
      assert.equal(observation.frames,observation.rate);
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
    console.log("RTR_PCM_CAPTURE_TRACE_SUCCESS",JSON.stringify(levels));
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
