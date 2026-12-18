import test from "node:test";
import assert from "node:assert/strict";
import {matchKernelSampleRate,readConvolutionInput} from "../src/progressive-convolution.mjs";

test("resampling a convolution kernel preserves its continuous-time area",async()=>{
  class OfflineContext{
    constructor(channels,frames,sampleRate){this.channels=channels;this.frames=frames;this.sampleRate=sampleRate;this.destination={};}
    createBuffer(){return {copyToChannel(){}};}
    createBufferSource(){return {connect(){},start(){}};}
    async startRendering(){
      return {getChannelData:()=>new Float32Array(this.frames).fill(.5)};
    }
  }
  const result=await matchKernelSampleRate({sampleRate:48_000},
    {origin:0,sampleRate:44_100,channels:[Float32Array.of(1)]},{Context:OfflineContext});
  assert.equal(result.sampleRate,48_000);
  assert.ok(Math.abs(result.channels[0][0]-.5*(48_000/44_100))<1e-6,
    String(result.channels[0][0]));
});

test("offline convolution input owns one buffer and copies bounded reads directly at channel offsets",async()=>{
  const allocations=[],copies=[],reads=[];
  const offline={createBuffer(channels,frames,rate){
    const storage=Array.from({length:channels},()=>new Float32Array(frames));
    allocations.push({channels,frames,rate});
    return {storage,copyToChannel(samples,index,offset=0){
      copies.push([samples.length,index,offset]);storage[index].set(samples,offset);
    }};
  }};
  const source={channelCount:2,sampleRate:44100,async read(start,count,{priority}){
    reads.push([start,count,priority]);
    return {startFrame:start,channels:[Float32Array.from({length:count},(_,i)=>start+i),
      Float32Array.from({length:count},(_,i)=>-(start+i))]};
  }};
  const options={blockLimit:3,priority:"scrub",errorMessage:"bad read"};
  const input=await readConvolutionInput(offline,source,7,8,options);
  assert.deepEqual(allocations,[{channels:2,frames:8,rate:44100}]);
  assert.deepEqual(reads,[[7,3,"scrub"],[10,3,"scrub"],[13,2,"scrub"]]);
  assert.deepEqual(copies,[[3,0,0],[3,1,0],[3,0,3],[3,1,3],[2,0,6],[2,1,6]]);
  assert.deepEqual(input.storage.map(c=>Array.from(c)),[[7,8,9,10,11,12,13,14],[-7,-8,-9,-10,-11,-12,-13,-14]]);
  const invalid={...source,async read(){return {startFrame:0,channels:[Float32Array.of(1)]};}};
  await assert.rejects(readConvolutionInput(offline,invalid,7,8,options),/bad read/);
  const controller=new AbortController(),beforeCopies=copies.length,beforeReads=reads.length;
  const aborting={...source,async read(...args){const result=await source.read(...args);controller.abort();return result;}};
  await assert.rejects(readConvolutionInput(offline,aborting,7,8,{...options,signal:controller.signal}),
    {name:"AbortError",message:"PCM window decode aborted"});
  assert.equal(copies.length,beforeCopies);assert.equal(reads.length,beforeReads+1);
  const beforeAllocations=allocations.length;
  await assert.rejects(readConvolutionInput(offline,source,7,8,{...options,signal:controller.signal}),{name:"AbortError"});
  assert.equal(allocations.length,beforeAllocations);
});
