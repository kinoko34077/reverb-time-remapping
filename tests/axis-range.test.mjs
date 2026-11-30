import test from "node:test";
import assert from "node:assert/strict";
import {editAxisRange} from "../app/axis-range.mjs";
test("both wave axes share half-open endpoint crossing and clamp to the actual domain",()=>{
  const initial={rangeStartFrame:10,rangeEndFrame:20};
  assert.deepEqual(editAxisRange(initial,"a",25,100),{rangeStartFrame:25,rangeEndFrame:26});
  assert.deepEqual(editAxisRange(initial,"b",5,100),{rangeStartFrame:4,rangeEndFrame:5});
  assert.deepEqual(editAxisRange(initial,"a",101,100),{rangeStartFrame:99,rangeEndFrame:100});
  assert.deepEqual(editAxisRange(initial,"b",-1,100),{rangeStartFrame:0,rangeEndFrame:1});
  assert.deepEqual(editAxisRange(initial,"b",80,100),{rangeStartFrame:10,rangeEndFrame:80});
  assert.throws(()=>editAxisRange(initial,"a",0,0),RangeError);
});
