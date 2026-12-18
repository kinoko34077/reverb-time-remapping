import test from "node:test";
import assert from "node:assert/strict";
import {createProgressivePaddedReader,createProgressiveShiftedSourceReader,
  createProgressiveSignedComparisonReader,createFiniteAlignedReader} from "../src/progressive-signed-reader.mjs";

function reader(channels,sampleRate=10,maxReadFrames=16){
  return {sourceFrames:channels[0].length,channelCount:channels.length,sampleRate,maxReadFrames,
    async read(startFrame,frameCount){
      return {startFrame,channels:channels.map(channel=>channel.slice(startFrame,startFrame+frameCount))};
    }};
}

test("signed Source reader inserts leading silence and preserves bounded range reads",async()=>{
  const source=reader([Float32Array.of(1,2,3,4)]);
  const shifted=createProgressiveShiftedSourceReader(source,{originFrame:-2,outputFrames:7,maxReadFrames:4});
  const first=await shifted.read(0,4),second=await shifted.read(4,3);
  assert.deepEqual([...first.channels[0],...second.channels[0]],[0,0,1,2,3,4,0]);
  await assert.rejects(shifted.read(0,5),/上限/);
});

test("signed output padding preserves Wet PCM range reads and zero-fills the short tail",async()=>{
  const wet=reader([Float32Array.of(1,2,3)]);
  const padded=createProgressivePaddedReader(wet,{outputFrames:6,maxReadFrames:4});
  const a=await padded.read(1,4),b=await padded.read(5,1);
  assert.deepEqual([...a.channels[0]],[2,3,0,0]);
  assert.deepEqual([...b.channels[0]],[0]);
  await assert.rejects(padded.read(0,5),/上限/);
});

test("signed comparison aligns Wet to negative origin, mixes Source at its real time, and updates mix live",async()=>{
  const source=reader([Float32Array.of(10,20,30,40)]);
  const wet=reader([Float32Array.of(1,2,3,4,5,6)]);
  const comparison=createProgressiveSignedComparisonReader(source,wet,{originFrame:-2,mix:.5});
  assert.deepEqual([...(await comparison.read(0,6)).channels[0]],[.5,1,6.5,12,17.5,23]);
  comparison.setMix(1,"wet",2);
  assert.deepEqual([...(await comparison.readWet(0,6)).channels[0]],[1,2,3,4,5,6]);
  assert.deepEqual([...(await comparison.read(0,6)).channels[0]],[2,4,6,8,10,12]);
});

test("signed comparison keeps stereo sides and zero pads the source tail",async()=>{
  const source=reader([Float32Array.of(1,2),Float32Array.of(3,4)]);
  const wet=reader([Float32Array.of(5,6,7),Float32Array.of(8,9,10)]);
  const comparison=createProgressiveSignedComparisonReader(source,wet,{originFrame:-1,mix:0});
  const output=await comparison.read(0,3);
  assert.deepEqual([...output.channels[0]],[0,1,2]);
  assert.deepEqual([...output.channels[1]],[0,3,4]);
});

test("finite alignment borrows support, expands without physical padding and owns returned stereo windows",async()=>{
  const source={origin:3,sampleRate:48000,channels:[Float32Array.of(1,-2,3)]};
  const aligned=createFiniteAlignedReader(source,{start:-1000000000,end:1000000000,channelCount:2,maxReadFrames:5});
  assert.equal(aligned.sourceFrames,2000000000);
  assert.equal(aligned.channels,undefined);
  const block=await aligned.read(1000000001,5);
  assert.deepEqual(block.channels,[Float32Array.of(0,0,1,-2,3),Float32Array.of(0,0,1,-2,3)]);
  block.channels[0][2]=99;
  assert.equal(source.channels[0][0],1);assert.equal(block.channels[1][2],1);
  const expanded=aligned.withInterval({start:1,end:1000000001});
  assert.deepEqual((await expanded.read(0,5)).channels,[Float32Array.of(0,0,1,-2,3),Float32Array.of(0,0,1,-2,3)]);
  await assert.rejects(aligned.read(0,6),/上限/);
  assert.throws(()=>aligned.withInterval({start:4,end:10}),/cover PCM/);
});


test("zero-gain branches skip PCM work while explicit Wet inspection remains available",async()=>{
  let dryReads=0,wetReads=0;
  const source=reader([Float32Array.of(1,2,3,4)],10,2),wet=reader([Float32Array.of(2,4,6,8,10,12)],10,6);
  const sr=source.read,wr=wet.read;
  source.read=async(s,n)=>{dryReads++;assert.ok(n<=2);return sr(s,n);};
  wet.read=async(s,n)=>{wetReads++;return wr(s,n);};
  const c=createProgressiveSignedComparisonReader(source,wet,{originFrame:-1,mix:0,maxReadFrames:6});
  assert.deepEqual([...(await c.read(0,6)).channels[0]],[0,1,2,3,4,0]);
  assert.equal(dryReads,2);assert.equal(wetReads,0);
  assert.throws(()=>createProgressiveSignedComparisonReader({...source,maxReadFrames:0},wet,{originFrame:0,maxReadFrames:6}),/reader/);
  assert.deepEqual([...(await c.readWet(0,6)).channels[0]],[2,4,6,8,10,12]);
  c.setMix(1);assert.deepEqual([...(await c.read(0,6)).channels[0]],[2,4,6,8,10,12]);
  assert.equal(dryReads,2);assert.equal(wetReads,2);
  c.setMix(.5);assert.deepEqual([...(await c.read(0,6)).channels[0]],[1,2.5,4,5.5,7,6]);
  c.dispose();await assert.rejects(c.read(0,1),/disposed/);await assert.rejects(c.readWet(0,1),/disposed/);
});
test("signed comparison uses one gain snapshot across asynchronous reads",async()=>{
  const source=reader([Float32Array.of(1,2)]),wet=reader([Float32Array.of(3,4)]);
  const wr=wet.read;let finish;
  wet.read=async(s,n)=>{await new Promise(r=>finish=r);return wr(s,n);};
  const c=createProgressiveSignedComparisonReader(source,wet,{originFrame:0,mix:.5});
  const pending=c.read(0,2);c.setMix(0);finish();
  assert.deepEqual([...(await pending).channels[0]],[2,3]);
  assert.deepEqual([...(await c.read(0,2)).channels[0]],[1,2]);c.dispose();
});
