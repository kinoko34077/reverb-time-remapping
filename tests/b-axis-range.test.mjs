import test from "node:test";
import assert from "node:assert/strict";
import {editAxisRange} from "../src/axis-range.mjs";
import {reconcileLoopEndpoint} from "../shared/atf/player-ab-markers.mjs";
test("B endpoint crossing uses the same ATF interval policy",()=>{
  const r={rangeStartFrame:10,rangeEndFrame:20};
  for(const edge of ["a","b"])for(const frame of [-1,5,15,25,100,101]){const a=reconcileLoopEndpoint({a:10,b:20},edge,frame,100);assert.deepEqual(editAxisRange(r,edge,frame,100),{rangeStartFrame:a.a,rangeEndFrame:a.b});}
  assert.deepEqual(editAxisRange(r,"a",25,100),{rangeStartFrame:25,rangeEndFrame:35});
  assert.deepEqual(editAxisRange(r,"b",5,100),{rangeStartFrame:0,rangeEndFrame:5});
});
