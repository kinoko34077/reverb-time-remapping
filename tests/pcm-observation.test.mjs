import test from "node:test";
import assert from "node:assert/strict";
import {observeStereoInterval,decodeClockedBlock,resolveClockedObservationStart,PCM_CLOCK_SCALE} from "./helpers/pcm-observation.mjs";
const block=(startFrame,left,right)=>({startFrame,channels:[Float32Array.from(left),Float32Array.from(right)]});
test("absolute stereo PCM interval is measured once, including partial boundary blocks",()=>{
  const a=block(0,[1,2,3,4],[0,0,0,0]),b=block(4,[5,6,7,8],[1,1,1,1]);
  assert.deepEqual(observeStereoInterval([b,a],2,4),{frames:4,sum:9+16+25+36+2,peak:6});
});
test("PCM observation rejects gaps, duplicate frames, invalid stereo and nonfinite values",()=>{
  const a=block(0,[1,2],[0,0]),b=block(3,[4],[0]);
  assert.throws(()=>observeStereoInterval([a,b],0,4),/expected 2, observed 3/);
  assert.throws(()=>observeStereoInterval([a,a,b],0,4),/expected 2, observed 0/);
  assert.throws(()=>observeStereoInterval([a],0,4),/incomplete output PCM: 2\/4/);
  assert.throws(()=>observeStereoInterval([block(0,[NaN],[0])],0,1),/nonfinite/);
});

test("native sample clock preserves every distinct block when worklet time stalls then catches up",()=>{
  const clocked=(frame,reported,values)=>decodeClockedBlock({startFrame:reported,channels:[
    Float32Array.from(values),Float32Array.from(values,v=>-v),
    Float32Array.from(values,(_,i)=>(frame+i+1)/PCM_CLOCK_SCALE)]},0);
  const a=clocked(0,0,[1,2]),b=clocked(2,0,[3,4]),c=clocked(4,4,[5,6]),d=clocked(6,6,[7,8]),e=clocked(8,8,[9,10]);
  assert.deepEqual(observeStereoInterval([a,b,c,d,e],1,8),{frames:8,sum:2*(4+9+16+25+36+49+64+81),peak:9});
  const options={rate:48000,sourceRate:48000,windowStart:100,latency:2};
  const anchors=[{edge:"start",frame:0,sourceFrame:94},{edge:"end",frame:6,sourceFrame:100},{edge:"start",frame:6,sourceFrame:100}];
  assert.equal(resolveClockedObservationStart([a,b,c,d,e],anchors,options),8);
  assert.equal(resolveClockedObservationStart([a,b,c,d,e],anchors.slice(0,2),options),null);
  assert.throws(()=>resolveClockedObservationStart([a,b,c,d,e],[...anchors,{edge:"end",frame:8,sourceFrame:103}],options),/anchors disagree/);
  assert.throws(()=>resolveClockedObservationStart([a,b,c,d,e],[...anchors,{edge:"start",frame:6,sourceFrame:99}],options),/anchors disagree/);
  assert.throws(()=>observeStereoInterval([a,c,d,e],0,10),/expected 2, observed 4/);
  assert.throws(()=>observeStereoInterval([a,b,b,c,d,e],0,10),/expected 4, observed 2/);
  assert.throws(()=>clocked(4,6,[1,2]),/clocks? disagree|clock and reported/);
  assert.throws(()=>decodeClockedBlock({startFrame:0,channels:[Float32Array.of(1,2),Float32Array.of(1,2),
    Float32Array.of(1/PCM_CLOCK_SCALE,3/PCM_CLOCK_SCALE)]},0),/noncontiguous native/);
});
