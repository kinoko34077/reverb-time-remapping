import test from "node:test";
import assert from "node:assert/strict";
import {encodeSparseSource} from "../src/integrated-live-bridge.mjs";
test("T3 finite sparse encoding is exact, stereo and rejects nonzero samples above budget",()=>{
  const input={sampleRate:48000,channels:[Float32Array.of(0,1,0,1e-20),Float32Array.of(.2,0,-.5,0)]};
  assert.throws(()=>encodeSparseSource(input,3),/event budget/);
  const encoded=encodeSparseSource(input,4);
  assert.equal(encoded.frames,4);assert.equal(encoded.channels,2);
  const decoded=[new Float32Array(4),new Float32Array(4)];
  for(const {frame,samples} of encoded.events)samples.forEach((v,c)=>decoded[c][frame]=v);
  assert.deepEqual(decoded,input.channels);
});
