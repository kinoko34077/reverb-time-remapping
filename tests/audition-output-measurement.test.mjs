import test from "node:test";
import assert from "node:assert/strict";
import {measureAuditionOutput,measureAuditionBranches} from "../src/audition/browser-backend.mjs";
import {createPCMSpectrum} from "../shared/atf/pcm-spectrum.mjs";

test("synchronous output tap measurements reuse PCM scratch but retain independent results",()=>{
  const context={sampleRate:48000,currentTime:0},buffers=[[],[]];
  const taps=[0,1].map(index=>({context,fftSize:256,value:index===0?.75:-.5,
    getFloatTimeDomainData(out){buffers[index].push(out);out.fill(this.value);}}));
  const player={getOutputAnalysers:()=>taps,getBranchAnalysers:()=>({dry:taps,wet:taps})};
  const first=measureAuditionOutput(player,{spectrum:true});
  assert.deepEqual(first.levels,[{peak:.75,rms:.75},{peak:.5,rms:.5}]);
  assert.notEqual(buffers[0][0],buffers[1][0],"L/R scratch must be independent");
  const expected=createPCMSpectrum({sampleRate:48000,fftFrames:256}).measure({
    channels:[new Float32Array(256).fill(.75),new Float32Array(256).fill(-.5)],centerFrame:128});
  assert.deepEqual(first.spectrum.db,expected.db,"left-dominant spectrum must not be overwritten by right");
  const db=first.spectrum.db.slice();
  taps[0].value=.125;taps[1].value=.75;context.currentTime=1;
  const second=measureAuditionOutput(player,{spectrum:true});
  assert.deepEqual(second.levels,[{peak:.125,rms:.125},{peak:.75,rms:.75}]);
  assert.equal(second.contextTime,1);
  assert.notEqual(first.spectrum.db,second.spectrum.db);
  assert.deepEqual(first.spectrum.db,db);
  assert.deepEqual(first.levels,[{peak:.75,rms:.75},{peak:.5,rms:.5}]);
  for(let i=0;i<2;i++)assert.equal(buffers[i][0],buffers[i][1]);
  const branches=measureAuditionBranches(player,{spectrum:true});
  assert.notEqual(branches.dry.spectrum.db,branches.wet.spectrum.db);
  assert.deepEqual(branches.dry.levels,second.levels);
  for(let i=0;i<2;i++)assert.equal(buffers[i][0],buffers[i].at(-1));
  taps[0].value=NaN;assert.throws(()=>measureAuditionOutput(player),/nonfinite/);
  taps[0].value=1;taps[0].fftSize=taps[1].fftSize=512;
  assert.equal(measureAuditionOutput(player).frames,512);
  assert.notEqual(buffers[0][0],buffers[0].at(-1));
  taps[1].fftSize=256;assert.equal(measureAuditionOutput(player),null);
});
