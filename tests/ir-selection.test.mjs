import test from "node:test";
import assert from "node:assert/strict";
import {spectralSelection,editSpectralSelection} from "../app/ir-selection.mjs";

test("spectral range uses half-open bounds and a separate reference",()=>{
  const initial=spectralSelection({frames:100,start:10,end:30,reference:24,looping:true});
  assert.deepEqual(editSpectralSelection(initial,{edge:"b",frame:20}),{...initial,end:20,reference:19});
  assert.deepEqual(editSpectralSelection(initial,{edge:"a",frame:40}),{...initial,start:29,reference:29});
  assert.deepEqual(editSpectralSelection(initial,{delta:90}),{...initial,start:80,end:100,reference:94});
  assert.deepEqual(editSpectralSelection(initial,{delta:-90}),{...initial,start:0,end:20,reference:14});
});
test("zero-boundary reference need not lie in the inactive repeat range",()=>{
  const initial=spectralSelection({frames:100,start:10,end:30,reference:80,looping:false});
  assert.deepEqual(editSpectralSelection(initial,{edge:"b",frame:15}),{...initial,end:15});
  assert.equal(editSpectralSelection(initial,{delta:70}).reference,99);
  assert.deepEqual(spectralSelection({frames:1,start:10,end:0,reference:-1,looping:true}),
    {frames:1,start:0,end:1,reference:0,looping:true});
});
