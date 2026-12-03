import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("progressive convolution restores the selected history at source rate and resamples its whole tail",async()=>{
  const port=18768;
  const server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio"]});
    const page=await browser.newPage();
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/tests/browser/blank.html`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    const result=await page.evaluate(async()=>{
      const {renderConvolutionHistory}=await import("/src/progressive-convolution.mjs");
      const input=Float32Array.of(1,.5,-.25,.75,0);
      const source={sourceFrames:input.length,channelCount:1,sampleRate:48000,
        async read(start,count){return {startFrame:start,channels:[input.slice(start,start+count)]};}};
      const ir={origin:0,sampleRate:48000,channels:[Float32Array.of(.5,.25,-.1)]};
      const context=new OfflineAudioContext(1,8,48000);
      const result=await renderConvolutionHistory(context,source,ir,3);
      const reads=[];
      const highRate={sourceFrames:12,channelCount:1,sampleRate:96000,maxReadFrames:16,
        async read(start,count){reads.push({start,count});return {startFrame:start,
          channels:[Float32Array.from({length:count},(_,i)=>start+i+1)]};}};
      const highRateContext=new OfflineAudioContext(1,8,48000);
      const highRateIR={origin:0,sampleRate:48000,channels:[Float32Array.of(.5,.25,-.1)]};
      await renderConvolutionHistory(highRateContext,highRate,highRateIR,7);
      const {createLiveConvolutionGraph}=await import("/src/live-convolution.mjs");
      const sr=48000,checks=[];
      // Independent baseline: render actual prior input through the original
      // native delay graph and extract the original full tail coordinates.
      for(const [rate,channelCount,delay,target] of [[sr,1,3,9],[sr,2,17,5],[96000,2,3,17],[sr,1,3.5,9]]){
        const sourceData=Array.from({length:channelCount},(_,c)=>Float32Array.from({length:32},(_,i)=>Math.sin(i*.37+c)*.25));
        const kernel={origin:0,sampleRate:sr,channels:Array.from({length:channelCount},(_,c)=>Float32Array.of(.5,.2+c*.1,-.1))};
        const historySource={sourceFrames:32,channelCount,sampleRate:rate,maxReadFrames:8,
          async read(start,count){return {startFrame:start,channels:sourceData.map(c=>c.slice(start,start+count))};}};
        const frames=Math.round(delay)+2,history=Math.min(target,Math.ceil(frames*rate/sr)),outFrames=Math.max(1,Math.round(history*sr/rate));
        const sizes=[];
        const Context=function(ch,length,sampleRate){sizes.push({ch,length});return new OfflineAudioContext(ch,length,sampleRate);};
        const actual=await renderConvolutionHistory({sampleRate:sr},historySource,kernel,target,{predelaySeconds:delay/sr,Context});
        const offline=new OfflineAudioContext(channelCount,outFrames+frames,sr);
        const prior=offline.createBuffer(channelCount,history,rate);
        sourceData.forEach((c,i)=>prior.copyToChannel(c.subarray(target-history,target),i));
        const graph=createLiveConvolutionGraph(offline,{sourceChannels:channelCount,ir:kernel,wet:1,solo:"mix",predelaySeconds:delay/sr});
        const node=offline.createBufferSource();node.buffer=prior;node.connect(graph.input);graph.output.connect(offline.destination);node.start();
        const baseline=await offline.startRendering();graph.dispose();node.disconnect();
        let maxError=0;
        actual.channels.forEach((c,ch)=>{const b=baseline.getChannelData(ch);for(let i=0;i<c.length;i++)maxError=Math.max(maxError,Math.abs(c[i]-b[outFrames+i]));});
        checks.push({rate,channelCount,delay,target,frames,history,outFrames,sizes,maxError,actualLengths:actual.channels.map(c=>c.length)});
      }
      // 60 s placement, only three prior samples: the physical returned tail
      // is still long, but the offline convolution must contain five frames.
      const longDelay=60*sr-23,sizes=[];
      const Context=function(ch,length,rate){sizes.push({ch,length});return new OfflineAudioContext(ch,length,rate);};
      const long=await renderConvolutionHistory({sampleRate:sr},source,ir,3,{predelaySeconds:longDelay/sr,Context});
      const longTail=long.channels[0],offset=longDelay-3;
      return {tail:{...result,channels:result.channels.map(channel=>Array.from(channel))},reads,checks,
        long:{delay:longDelay,sizes,length:longTail.length,zeroPrefix:longTail.subarray(0,offset).every(v=>v===0),
          samples:Array.from(longTail.subarray(offset))}};
    });
    const tail=result.tail;
    assert.equal(tail.startFrame,3);
    assert.deepEqual(tail.channels.map(channel=>channel.length),[2]);
    assert.ok(Math.abs(tail.channels[0][0]-(-.1125))<1e-5,JSON.stringify(tail));
    assert.ok(Math.abs(tail.channels[0][1]-.025)<1e-5,JSON.stringify(tail));
    assert.deepEqual(result.reads,[{start:3,count:4}],"the IR tail duration must be converted to source-rate frames");
    for(const x of result.checks){
      assert.deepEqual(x.actualLengths,Array(x.channelCount).fill(x.frames));
      assert.deepEqual(x.sizes,[{ch:x.channelCount,length:x.outFrames+2+(Number.isInteger(x.delay)?0:Math.round(x.delay))}]);
      assert.ok(x.maxError<2e-4,JSON.stringify(x));
    }
    assert.deepEqual(result.long.sizes,[{ch:1,length:5}]);
    assert.equal(result.long.length,result.long.delay+2);
    assert.equal(result.long.zeroPrefix,true);
    const expected=[.5,.5,-.1+.125-.125,-.05-.0625,.025];
    result.long.samples.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-5,JSON.stringify(result.long.samples)));
    console.log("history PCM allocation observations",JSON.stringify(result.checks),JSON.stringify(result.long));
  }finally{await cleanupTestProcesses(browser,[server]);}
});
