import test from "node:test";
import assert from "node:assert/strict";
import {createProgressivePCMCache} from "../shared/atf/progressive-source-cache.mjs";
import {createProgressiveWetPCMReader} from "../src/progressive-wet-reader.mjs";

function offlineContext(){
  const node=()=>({gain:{value:1},connect(){},disconnect(){},start(){}});
  return class FakeOfflineAudioContext{
    constructor(_channels,length,sampleRate){this.length=length;this.sampleRate=sampleRate;this.destination={};}
    createBuffer(channelCount,length){
      const channels=Array.from({length:channelCount},()=>new Float32Array(length));
      return {copyToChannel(source,index,offset=0){channels[index].set(source,offset);},
        getChannelData(index){return channels[index];}};
    }
    createBufferSource(){return node();}
    createGain(){return node();}
    createChannelSplitter(){return node();}
    createChannelMerger(){return node();}
    createConvolver(){return node();}
    async startRendering(){
      return {getChannelData:()=>new Float32Array(this.length)};
    }
  };
}

async function waitUntil(predicate){
  for(let attempt=0;attempt<100;attempt++){
    if(predicate())return;
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.fail("the nested PCM read did not reach its expected cache state");
}

async function nestedReaders(){
  let finishPlayback;
  let playbackAborted=false;
  const sourcePriorities=[];
  const sourceCache=createProgressivePCMCache({sourceFrames:1024,channelCount:1,
    windowFrames:64,maxCachedWindows:2,maxReadFrames:64,maxConcurrentDecodes:1,
    decodeWindow:(start,length,{signal})=>{
      if(start!==0)return Promise.resolve([new Float32Array(length).fill(start)]);
      return new Promise((resolve,reject)=>{
        finishPlayback=()=>resolve([new Float32Array(length)]);
        signal.addEventListener("abort",()=>{
          playbackAborted=true;
          const error=Error("PCM window decode aborted");error.name="AbortError";reject(error);
        },{once:true});
      });
    }});
  const source={sourceFrames:1024,channelCount:1,sampleRate:48_000,windowFrames:64,maxReadFrames:64,
    read:(start,count,options)=>{sourcePriorities.push(options?.priority);return sourceCache.read(start,count,options);}};
  const wet=await createProgressiveWetPCMReader(source,{origin:0,sampleRate:48_000,
    channels:[Float32Array.of(1)]},{windowFrames:64,maxCachedWindows:2,maxReadFrames:64,
    Context:offlineContext()});
  return {sourceCache,source,wet,sourcePriorities,get playbackAborted(){return playbackAborted;},
    finishPlayback:()=>finishPlayback?.()};
}

test("Wet playback preserves playback priority in the nested Source PCM cache",async()=>{
  const fixture=await nestedReaders();
  try{
    const playback=fixture.source.read(0,64,{priority:"playback"})
      .then(()=>null,error=>error);
    await waitUntil(()=>fixture.sourceCache.stats().activeDecodes===1);
    const wetPlayback=fixture.wet.read(128,64,{priority:"playback"})
      .then(()=>null,error=>error);
    await waitUntil(()=>fixture.sourceCache.stats().queuedDecodes===1||fixture.playbackAborted);
    assert.equal(fixture.playbackAborted,false,
      "rendering a Wet playback window must not promote its Source read to scrub priority");
    fixture.finishPlayback();
    const [playbackError,wetError]=await Promise.all([playback,wetPlayback]);
    assert.equal(playbackError,null);
    assert.equal(wetError,null);
  }finally{fixture.wet.dispose();fixture.sourceCache.dispose();}
});

test("an explicit Wet scrub still preempts a lower-priority Source playback read",async()=>{
  const fixture=await nestedReaders();
  try{
    const playback=fixture.source.read(0,64,{priority:"playback"})
      .then(()=>null,error=>error);
    await waitUntil(()=>fixture.sourceCache.stats().activeDecodes===1);
    const wetScrub=fixture.wet.read(128,64,{priority:"scrub"})
      .then(()=>null,error=>error);
    try{await waitUntil(()=>fixture.sourcePriorities.includes("scrub"));}
    catch(error){throw Error(`${error.message}; ${JSON.stringify({
      sourcePriorities:fixture.sourcePriorities,source:fixture.sourceCache.stats(),wet:fixture.wet.stats()
    })}`);}
    assert.equal(fixture.playbackAborted,true,JSON.stringify({
      sourcePriorities:fixture.sourcePriorities,stats:fixture.sourceCache.stats()
    }));
    fixture.finishPlayback();
    const [playbackError,wetError]=await Promise.all([playback,wetScrub]);
    assert.equal(playbackError?.name,"AbortError");
    assert.equal(wetError,null);
  }finally{fixture.wet.dispose();fixture.sourceCache.dispose();}
});
