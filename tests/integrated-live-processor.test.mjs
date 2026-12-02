import test from "node:test";
import assert from "node:assert/strict";
import {encodeSparseSource} from "../src/integrated-live-bridge.mjs";
import {renderIntegratedContinuous} from "../src/integrated-continuous.mjs";

test("same T3 worklet processor synchronizes exact delayed Dry with Wet oracle, pauses and resets",async()=>{
  const sr=48000,n=8192,latency=512,blockSize=128;
  let Processor;
  // Run the production processor's process method with deterministic
  // render quanta; only the host messaging/registration surface is stubbed.
  // Browser integration separately exercises the actual WebAudio thread.
  globalThis.sampleRate=sr;globalThis.currentFrame=0;
  globalThis.AudioWorkletProcessor=class {
    constructor(){this.port={messages:[],postMessage(data){this.messages.push(structuredClone(data));}};}
  };
  globalThis.registerProcessor=(name,cls)=>{assert.equal(name,"rtr-integrated-stream");Processor=cls;};
  try{
    await import("../src/integrated-stream.worklet.mjs");
    const h={sampleRate:sr,channels:[Float32Array.from({length:4096},(_,i)=>.2*Math.sin(2*Math.PI*750*i/sr)),Float32Array.from({length:4096},(_,i)=>.2*Math.sin(2*Math.PI*1125*i/sr+.3))]};
    const input={sampleRate:sr,channels:[new Float32Array(n),new Float32Array(n)]};
    input.channels[0][0]=.6;input.channels[1][0]=-.4;
    input.channels[0][1536]=.3;input.channels[1][1536]=.2;
    input.channels[0][3072]=1;
    const sparseSource=encodeSparseSource(input),processor=new Processor({processorOptions:{ir:h,inputChannels:2,maxEvents:4,sparseSource}});
    let commandId=0;
    const command=(op,value)=>{
      processor.port.onmessage({data:{type:"control",op,value,id:++commandId}});
      const result=processor.port.messages.at(-1);assert.equal(result.id,commandId);assert.equal(result.type,"accepted",JSON.stringify(result));return result;
    };
    const quantum=()=>{
      const out=Array.from({length:2},()=>Array.from({length:2},()=>new Float32Array(blockSize)));
      assert.equal(processor.process([],out,{}),true);globalThis.currentFrame+=blockSize;return out;
    };
    const rates=new Map([[0,1],[1024,0],[4096,-.5],[6144,1]]);
    const wet=[new Float32Array(n),new Float32Array(n)],dry=wet.map(c=>c.slice()),clock=new Float64Array(n);
    const gated={...input,channels:input.channels.map(c=>c.slice())};gated.channels[0][3072]=0;
    let age=0,rate=1;
    command("play");
    for(let at=0;at<n;at+=blockSize){
      if(rates.has(at)){rate=rates.get(at);command("rate",rate);}
      if(at===2048)command("excitation",false);
      if(at===2560){
        const prior=command("pause");
        for(let j=0;j<5;j++)assert.ok(quantum().flat().every(c=>c.every(v=>v===0)));
        const resumed=command("play");
        assert.equal(resumed.stream.receivedFrames,prior.stream.receivedFrames);
        assert.equal(resumed.age,prior.age);assert.equal(resumed.stream.retainedEvents,prior.stream.retainedEvents);
      }
      for(let i=0;i<blockSize;i++){clock[at+i]=age;age+=rate;}
      const out=quantum();
      out[0].forEach((c,i)=>wet[i].set(c,at));out[1].forEach((c,i)=>dry[i].set(c,at));
    }
    const reference=renderIntegratedContinuous(gated,h,clock);
    for(let ch=0;ch<2;ch++)for(let i=0;i<n;i++){
      const k=i-latency;
      assert.equal(dry[ch][i],k<0?0:gated.channels[ch][k]);
      assert.ok(Math.abs(wet[ch][i]-(k<0?0:reference.channels[ch][k]))<2e-6,"Wet mismatch at "+i);
    }
    const prior=command("pause");assert.equal(prior.stream.retainedEvents,2);assert.equal(prior.stream.receivedFrames,n);assert.equal(prior.age,age);
    const reset=command("reset");assert.equal(reset.stream.receivedFrames,0);assert.equal(reset.age,0);assert.equal(reset.stream.retainedEvents,0);
    command("excitation",true);command("play");
    for(let i=0;i<latency/blockSize;i++)assert.ok(quantum().flat().every(c=>c.every(v=>v===0)));
    assert.equal(quantum()[1][0][0],input.channels[0][0]);
    processor.port.onmessage({data:{type:"dispose"}});
    assert.equal(processor.process([],[[new Float32Array(blockSize),new Float32Array(blockSize)]],{}),false);
  }finally{
    delete globalThis.sampleRate;delete globalThis.currentFrame;delete globalThis.AudioWorkletProcessor;delete globalThis.registerProcessor;
  }
});
