import test from "node:test";
import assert from "node:assert/strict";
import {renderIntegratedSegmentsRaw} from "../src/integrated-segments.mjs";
import {integratedRaw} from "./helpers/time-reference.mjs";

const sr=48000;
const pcm=(channels,origin=0)=>({origin,sampleRate:sr,channels:channels.map(channel=>Float32Array.from(channel))});

async function directConvolve(input,kernel){
  const length=input.channels[0].length+kernel.channels[0].length-1;
  const count=Math.max(input.channels.length,kernel.channels.length);
  const channels=Array.from({length:count},()=>new Float32Array(length));
  for(let channel=0;channel<count;channel++){
    const x=input.channels[input.channels.length===1?0:channel];
    const h=kernel.channels[kernel.channels.length===1?0:channel];
    for(let n=0;n<length;n++){
      let sum=0;
      for(let p=0;p<x.length;p++){
        const k=n-p;if(k>=0&&k<h.length)sum+=x[p]*h[k];
      }
      channels[channel][n]=Math.fround(sum);
    }
  }
  return {origin:input.origin,sampleRate:input.sampleRate,channels};
}

function assertPCMClose(actual,expected){
  assert.equal(actual.length,expected.length);
  const peak=Math.max(1,...Array.from(expected,Math.abs));
  for(let i=0;i<actual.length;i++)
    assert.ok(Math.abs(actual[i]-expected[i])<=1e-6*peak,{i,actual:actual[i],expected:expected[i]});
}

test("piecewise Integrated history preserves per-excitation anchors through speed changes and seeks",async()=>{
  const input=pcm([
    Array.from({length:64},(_,i)=>i%13===0?Math.sin(i*.51):i%5===0?.03*Math.cos(i*.7):0),
    Array.from({length:64},(_,i)=>i%11===0?.7*Math.cos(i*.39):i%7===0?-.02:0)
  ]);
  const ir=pcm([[.8,.4,-.2,.3,.11],[-.3,.2,.6,-.1,.05]]);
  const clock=Float64Array.from({length:64},(_,i)=>i<16?10+.75*i:i<32?22+(i-16)*.25:i<48?26-(i-32):10+(i-48)*.5);
  const segments=[{start:0,end:16,speed:.75},{start:16,end:32,speed:.25},
    {start:32,end:48,speed:-1},{start:48,end:64,speed:.5}];
  const options={segments,convolve:directConvolve};
  for(const boundaryRange of [{lo:0,hi:5,boundary:"zero"},{lo:1,hi:4,boundary:"zero"}]){
    const actual=await renderIntegratedSegmentsRaw(input,ir,clock,{...options,range:boundaryRange});
    for(let channel=0;channel<ir.channels.length;channel++){
      const stereoExpected=integratedRaw(input.channels[channel],ir.channels[channel],clock,
        {inputOrigin:input.origin,range:boundaryRange});
      assertPCMClose(actual.channels[channel],stereoExpected.samples);
    }
    assert.equal(actual.stats.clockSegments,4);
    assert.ok(actual.stats.phaseGroups>=4);
  }
});

test("a frozen clock admits new excitations while preserving prior history",async()=>{
  const input=pcm([[1,0,2,0,0,0,0,0]]);
  const ir=pcm([[1,.5,-.25]]);
  const clock=Float64Array.from({length:8},(_,i)=>i<3?i:2);
  const actual=await renderIntegratedSegmentsRaw(input,ir,clock,{segments:[
    {start:0,end:3,speed:1},{start:3,end:8,speed:0}
  ],convolve:directConvolve});
  const expected=integratedRaw(input.channels[0],ir.channels[0],clock).samples;
  assertPCMClose(actual.channels[0],expected);
});

test("clock segmentation fails closed on an undisclosed speed change",async()=>{
  const input=pcm([[1,0,1,0]]),ir=pcm([[1,.5]]),clock=Float64Array.of(0,1,3,4);
  await assert.rejects(()=>renderIntegratedSegmentsRaw(input,ir,clock,{
    segments:[{start:0,end:4,speed:1}],convolve:directConvolve
  }),/not affine/);
});

test("non-dyadic equal anchors retain their onset contribution across a frozen segment",async()=>{
  const input=pcm([[1,0]]),ir=pcm([[1,.5]]),clock=Float64Array.of(2/3,2/3);
  const actual=await renderIntegratedSegmentsRaw(input,ir,clock,{segments:[
    {start:0,end:1,speed:0},{start:1,end:2,speed:0}
  ],convolve:directConvolve});
  assert.deepEqual(Array.from(actual.channels[0]),[1,1]);
});

test("large clock offsets do not hide an unreported whole-frame seek",async()=>{
  const input=pcm([[1,0,0]]),ir=pcm([[1,.5,.25,.125]]);
  const clock=Float64Array.of(1_000_000_000,1_000_000_001,1_000_000_003);
  await assert.rejects(()=>renderIntegratedSegmentsRaw(input,ir,clock,{
    segments:[{start:0,end:3,speed:1}],convolve:directConvolve
  }),/not affine/);
});
