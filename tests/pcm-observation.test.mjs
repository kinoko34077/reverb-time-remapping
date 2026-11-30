import test from "node:test";
import assert from "node:assert/strict";
import {observeStereoInterval} from "./helpers/pcm-observation.mjs";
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
