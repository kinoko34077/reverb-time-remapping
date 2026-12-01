import test from "node:test";
import assert from "node:assert/strict";
import {renderIntegratedContinuous} from "../src/integrated-continuous.mjs";
import {renderIntegratedRaw} from "../src/integrated-raw.mjs";
import {validateContributionSchedule,renderContributionSchedule,createContributionReferenceSession} from "../src/integrated-reference-session.mjs";

const sampleRate=48000;
const pcm=(channels,origin=0)=>({sampleRate,origin,channels:channels.map(c=>Float32Array.from(c))});
const tone=()=>pcm([Array.from({length:4096},(_,i)=>.2*Math.sin(2*Math.PI*750*i/sampleRate))]);
const eventPCM=(length,events)=>{
  const a=new Float32Array(length);for(const [i,v] of events)a[i]=v;return pcm([a]);
};
const rms=(a,start,end)=>Math.sqrt(a.subarray(start,end).reduce((s,v)=>s+v*v,0)/(end-start));
const close=(a,b)=>{assert.equal(a.length,b.length);for(let i=0;i<a.length;i++)assert.ok(Math.abs(a[i]-b[i])<=1e-6*Math.max(1,Math.abs(b[i])),`frame ${i}: ${a[i]} vs ${b[i]}`);};

test("T3 continuous ordinary history stays exact including stereo and signed placement",()=>{
  const x=pcm([[1,.2,0,-.5],[-.2,1,0,.1]],2),h=pcm([[.3,0,1,-.2],[.1,.2,0,-.3]]);
  const clock=Float64Array.from({length:20},(_,i)=>-4+i);
  for(const delay of [-4,0,3]){
    const settings={clockOrigin:-4,delay};
    const a=renderIntegratedContinuous(x,h,clock,settings),b=renderIntegratedRaw(x,h,clock,settings);
    assert.equal(a.algorithm,"exact-raw");assert.equal(a.origin,-4);
    a.channels.forEach((c,i)=>close(c,b.channels[i]));
  }
});

test("T3 held age keeps non-DC carrier after input ends; ordinary phase history is not a frozen sample",()=>{
  const h=tone(),x=eventPCM(1,[[0,1]]),clock=Float64Array.from({length:8192},(_,i)=>Math.min(i,2048));
  const result=renderIntegratedContinuous(x,h,clock);
  const a=result.channels[0];
  assert.equal(result.algorithm,"per-excitation-atf-spectral");assert.equal(result.history.excitations,1);
  assert.ok(rms(a,4096,7168)>.06);
  let crosses=0;for(let i=4097;i<7168;i++)if(a[i-1]<=0&&a[i]>0)crosses++;
  const hz=crosses*sampleRate/3072;
  assert.ok(Math.abs(hz-750)<35,`held carrier ${hz} Hz`);
  assert.ok(rms(renderIntegratedRaw(x,h,clock).channels[0],4096,7168)<1e-6);
});

test("same age anchor does not merge independent excitation phases; stopped input can revive held history",()=>{
  const h=tone(),clock=Float64Array.from({length:8192},(_,i)=>i<1024?i:i<4096?1024:i<5120?6000:i<6144?512:512+(i-6144));
  const p1=1100,p2=1116,length=p2+1;
  const a=renderIntegratedContinuous(eventPCM(length,[[p1,1]]),h,clock);
  const b=renderIntegratedContinuous(eventPCM(length,[[p2,.7]]),h,clock);
  const pair=renderIntegratedContinuous(eventPCM(length,[[p1,1],[p2,.7]]),h,clock);
  const merged=renderIntegratedContinuous(eventPCM(length,[[p1,1.7]]),h,clock);
  const y=pair.channels[0],expected=Float32Array.from(a.channels[0],(v,i)=>v+b.channels[0][i]);
  close(y,expected);
  assert.equal(pair.history.excitations,2);assert.equal(pair.stats.peakSynths,1);
  assert.equal(b.channels[0].slice(0,p2).every(v=>v===0),true);
  assert.ok(y.slice(4096,5120).every(v=>v===0));
  assert.ok(rms(y,6656,7680)>.02);
  assert.ok(y.slice(2500,3500).some((v,i)=>Math.abs(v-merged.channels[0][2500+i])>.005));
});

test("bounded continuous experiment rejects missing history, work and memory instead of dropping contributions",()=>{
  const h=tone(),x=eventPCM(32,[[0,1],[16,.5]]),clock=new Float64Array(4096);
  assert.throws(()=>renderIntegratedContinuous(x,h,clock,{maxHops:1}),/hop budget/);
  assert.throws(()=>renderIntegratedContinuous(x,h,clock,{maxBytes:1}),/budget/);
  assert.throws(()=>renderIntegratedContinuous(x,h,clock,{clockOrigin:1}),/missing placement/);
  assert.throws(()=>renderIntegratedContinuous(x,h,[0,,1]),/finite clock/);
  assert.throws(()=>renderIntegratedContinuous(x,h,clock,{range:{lo:1,hi:1}}),/IR range/);
  for(const boundary of ["repeat","pingpong"]){
    const a=renderIntegratedContinuous(x,h,Float64Array.from({length:4096},(_,i)=>-i*.5),{range:{lo:512,hi:1024,boundary}});
    assert.ok(a.channels[0].every(Number.isFinite));assert.ok(rms(a.channels[0],2048,4096)>.02);
  }
});

test("finite T3 schedule preserves signed coordinates, explicit excitation cutoff and shared comparison",()=>{
  const x=eventPCM(4096,[[0,.5],[512,.7],[2048,1]]),h=tone(),delay=-128;
  const schedule={sampleRate,outputFrames:8192,holdStart:1024,holdEnd:4096,excitationFrames:1024,resumeRate:-.5};
  const wet=renderContributionSchedule(x,h,schedule,{delay});
  const session=createContributionReferenceSession(x,h,schedule,wet,{delay});
  assert.equal(session.timeline.start,-128);assert.equal(session.timeline.end,8064);
  assert.equal(session.contribution.history.excitations,2);
  assert.equal(session.signals.dry.channels[0][128],.5);
  assert.ok(Math.abs(session.signals.dry.channels[0][640]-.7)<1e-6);
  assert.equal(session.signals.dry.channels[0][2176],0);
  assert.equal(session.select("integrated-reference",.5,"wet"),wet);
  assert.equal(session.select("integrated-reference",.5,"dry"),session.signals.dry);
  const mixed=session.select("integrated-reference",.5,"mix");
  assert.equal(mixed.origin,-128);
  for(let i=0;i<8192;i++)assert.ok(Math.abs(mixed.channels[0][i]-(session.signals.dry.channels[0][i]+wet.channels[0][i])*.5)<1e-6);
  assert.throws(()=>session.select("integrated-reference",.5,"mix",{normalCalibration:"compensated"}),/natural Mix/);
  assert.throws(()=>validateContributionSchedule({...schedule,outputFrames:512,holdStart:1,holdEnd:2},{sourceFrames:4096,sampleRate,delay}),/cover/);
  assert.throws(()=>validateContributionSchedule({...schedule,sampleRate:44100},{sourceFrames:4096,sampleRate,delay}),/schedule/);
  assert.throws(()=>createContributionReferenceSession(x,h,schedule,{...wet,origin:0},{delay}),/coordinates/);
});
