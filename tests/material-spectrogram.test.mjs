import test from "node:test";
import assert from "node:assert/strict";
import {spectrogramColumnFrame,spectrogramRowBin} from "../app/material-spectrogram-view.mjs";
import {spectrumFrequencyAt,spectrumFrequencyFraction} from "../app/spectrum-plot.mjs";
test("spectrogram columns sample the same half-open time range and bins as measurement",()=>{
  const centers=Array.from({length:128},(_,i)=>spectrogramColumnFrame(i,128,4800,9600));
  assert.ok(centers.every((x,i)=>x>=4800&&x<9600&&(!i||x>centers[i-1])));
  assert.equal(spectrogramColumnFrame(0,1,9,10),9);
  const rows=Array.from({length:144},(_,i)=>spectrogramRowBin(i,144,20000,48000/2048,1025));
  assert.ok(rows.every((x,i)=>x>=1&&x<=1024&&(!i||x<=rows[i-1])));
  for(const f of [0,.1,.5,.9,1])assert.ok(Math.abs(spectrumFrequencyFraction(spectrumFrequencyAt(f,20000),20000)-f)<1e-10);
});
