import test from "node:test";
import assert from "node:assert/strict";
import {pcmRMS,rmsCorrection,createLocalRMSCalibration,measureProgressiveRMSCorrection} from "../src/level-calibration.mjs";
test("common RMS calibration preserves interchannel relationship and bounds",()=>{
  const l=Float32Array.of(1,1,.1,.1),r=l.map(x=>-x);
  assert.ok(Math.abs(pcmRMS([l,r])-Math.sqrt(.505))<1e-7);
  const c=createLocalRMSCalibration([l,r],2);
  assert.equal(c.scaleAt(3,"natural"),1);
  assert.ok(Math.abs(c.scaleAt(3,"compensated")-Math.sqrt(.505)/.1)<1e-6);
  assert.ok(Math.abs(c.scaleAt(0,"compensated")-Math.sqrt(.505))<1e-7);
  assert.equal(rmsCorrection(1,0),1);assert.equal(rmsCorrection(1,1e-10),8);
  assert.equal(createLocalRMSCalibration([Float32Array.of(0,0)],1).scaleAt(0,"compensated"),1);
  assert.throws(()=>c.scaleAt(0,"invalid"),/不正/);assert.throws(()=>c.scaleAt(NaN),/不正/);
  assert.throws(()=>pcmRMS([l],2,2),/不正/);
});

test("bounded progressive calibration measures the selected Source/Wet second",async()=>{
  const makeReader=(values,rate=48_000)=>({sourceFrames:values.length,channelCount:1,sampleRate:rate,
    reads:[],async read(startFrame,frameCount,{priority}={}){
      this.reads.push({startFrame,frameCount,priority});
      return {startFrame,channels:[values.slice(startFrame,startFrame+frameCount)]};
    }});
  const source=makeReader(Float32Array.from({length:100},()=>1));
  const wet=makeReader(Float32Array.from({length:100},()=>.25));
  const measured=await measureProgressiveRMSCorrection(source,wet,{windowFrames:10,centerFrame:50,priority:"playback"});
  assert.deepEqual(measured.windowStarts,[45]);
  assert.equal(measured.scale,4);
  assert.equal(measured.sampleCount,10);
  assert.deepEqual(source.reads,[{startFrame:45,frameCount:10,priority:"playback"}]);
  assert.deepEqual(wet.reads,[{startFrame:45,frameCount:10,priority:"playback"}]);
  const offsetSource=makeReader(Float32Array.from({length:100},()=>1));
  const offsetWet=makeReader(Float32Array.from({length:120},()=>.5));
  const offsetMeasurement=await measureProgressiveRMSCorrection(offsetSource,offsetWet,
    {windowFrames:10,centerFrame:50,wetFrameOffset:7,priority:"playback"});
  assert.deepEqual(offsetMeasurement.windowStarts,[45]);
  assert.equal(offsetMeasurement.scale,2);
  assert.deepEqual(offsetWet.reads,[{startFrame:52,frameCount:10,priority:"playback"}]);
  const noOverlapSource=makeReader(Float32Array.from({length:100},()=>1));
  const noOverlapWet=makeReader(Float32Array.from({length:100},()=>.5));
  const noOverlap=await measureProgressiveRMSCorrection(noOverlapSource,noOverlapWet,
    {windowFrames:10,centerFrame:50,wetFrameOffset:100,priority:"playback"});
  assert.equal(noOverlap.scale,1,"nonoverlapping signed Wet keeps its natural level");
  assert.equal(noOverlap.noOverlap,true);
  assert.equal(noOverlap.sampleCount,0);
  assert.deepEqual(noOverlapSource.reads,[]);assert.deepEqual(noOverlapWet.reads,[]);
  assert.equal(rmsCorrection(0,1),1,"silent reference does not attenuate a valid signal");
});
