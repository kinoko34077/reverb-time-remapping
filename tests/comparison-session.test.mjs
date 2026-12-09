import test from "node:test";
import assert from "node:assert/strict";
import {makeSource,makeIR,readLocalWav,SOURCE_TYPES,IR_TYPES} from "../src/materials.mjs";
import {prepareComparison} from "../src/comparison-session.mjs";
import {readSeries,describeSeries} from "../src/audition/browser-backend.mjs";
import {referenceConvolution} from "./helpers/time-reference.mjs";
const sr=48000,mono=async(x,h)=>Float32Array.from(referenceConvolution(x,h).samples);
test("generated fixtures are deterministic, finite and nonempty",()=>{
  for(const kind of SOURCE_TYPES){
    const x=makeSource(kind,{seconds:.1});
    assert.equal(x.channels[0].length,4800);
    assert.ok(x.channels[0].every(Number.isFinite));assert.ok(x.channels[0].some(v=>v!==0));
    assert.deepEqual(x,makeSource(kind,{seconds:.1}));
  }
  for(const kind of IR_TYPES){
    const h=makeIR(kind,{seconds:.1});
    assert.equal(h.channels.length,2);assert.ok(h.channels.every(c=>c.length===4800&&c.every(Number.isFinite)&&c.some(v=>v!==0)));
  }
});
test("common interval, Dry bypass, reverse origin and natural common gain",async()=>{
  const x={sampleRate:sr,origin:0,channels:[Float32Array.of(1,2)]};
  const h={sampleRate:sr,origin:0,channels:[Float32Array.of(.5,.25),Float32Array.of(-.5,.25)]};
  const c=await prepareComparison(x,h,{predelay:-1/sr,renderMono:mono});
  assert.deepEqual(c.interval,{start:-2,end:2});
  assert.equal(c.outputFor("reverse").timeline.start,-2);
  assert.deepEqual(c.outputFor("reverse").requiredSourceRange(0,2),{
    start:0,end:2,lookaheadFrames:1,tailFrames:0
  });
  assert.equal(c.select("dry",1),c.signals.dry);
  assert.equal(c.select("normal",.7,"wet"),c.signals.normal);
  assert.deepEqual(Array.from(c.signals.reverse.channels[0]),[.25,1,1,0]);
  assert.deepEqual(Array.from(c.select("normal",0).channels[0]),Array.from(c.signals.dry.channels[0]));
  assert.deepEqual(c.gain,{applied:1,ceiling:.9,strategy:"shared-output-protection"});
  assert.equal(c.signals.dry.channels[0][3],2,"material amplitude is not normalized to other modes");
  await assert.rejects(prepareComparison(x,h,{maxBytes:4,renderMono:mono}),/予算/);
});
test("Normal IR compensation matches the selected Source interval and scales only Wet",async()=>{
  const input={sampleRate:sr,origin:0,channels:[Float32Array.of(1,1,1,1)]};
  const ir={sampleRate:sr,origin:0,channels:[Float32Array.of(.1,.1)]};
  const session=await prepareComparison(input,ir,{renderMono:mono});
  const natural=session.select("normal",1,"wet",{normalCalibration:"natural"});
  assert.equal(natural,session.signals.normal);
  const compensated=session.select("normal",1,"wet",{normalCalibration:"compensated",normalCalibrationFrame:2});
  assert.ok(compensated.wetCalibrationScale>1);
  assert.ok(compensated.wetCalibrationScale<=8);
  assert.equal(compensated.playbackGainScale,compensated.wetCalibrationScale);
  assert.equal(compensated.normalWetCalibration.windowFrames,4);
  const mixed=session.select("normal",.5,"mix",{normalCalibration:"compensated",normalCalibrationFrame:2});
  const sourceOffset=-session.interval.start;
  const expected=.5+.5*session.signals.normal.channels[0][sourceOffset]*compensated.wetCalibrationScale;
  assert.ok(Math.abs(mixed.channels[0][sourceOffset]-expected)<1e-6);
  assert.ok(Math.abs(session.select("normal",.5,"mix",{normalCalibration:"natural"}).channels[0][sourceOffset]-
    (.5+.5*session.signals.normal.channels[0][sourceOffset]))<1e-7);
});
test("Normal Wet calibration maps signed output frames back to the matching Source passage",async()=>{
  const input={sampleRate:2,origin:0,channels:[Float32Array.of(1,1,1,1,1,1)]};
  const ir={sampleRate:2,origin:0,channels:[Float32Array.of(.5)]};
  const session=await prepareComparison(input,ir,{predelay:-.5,irWindow:{start:0,duration:.5},renderMono:mono});
  const frame=session.timeline.frameAtTime(1);
  const selected=session.select("normal",1,"wet",
    {normalCalibration:"compensated",normalCalibrationFrame:frame});
  assert.equal(frame,3,"the player frame includes the signed timeline origin");
  assert.equal(selected.normalWetCalibration.windowStartFrame,1,
    "the one-second measurement centers on Source time 1s, not output frame 3");
});
test("mode output contract maps nonzero Source origins to local reader frames",async()=>{
  const x={sampleRate:sr,origin:10,channels:[Float32Array.of(1,2)]};
  const h={sampleRate:sr,origin:0,channels:[Float32Array.of(1,1)]};
  const c=await prepareComparison(x,h,{renderMono:mono});
  assert.deepEqual(c.outputFor("dry").requiredSourceRange(1,2),{
    start:0,end:2,lookaheadFrames:0,tailFrames:1
  });
});
test("mode output contract clamps converted ranges at source EOF",async()=>{
  const {createComparisonTimeline,createModeOutputContract}=await import("../src/comparison-timeline.mjs");
  const timeline=createComparisonTimeline({interval:{start:0,end:65},sampleRate:48000});
  const contract=createModeOutputContract({mode:"dry",timeline,sourceFrames:59,sourceSampleRate:44100,irFrames:1});
  assert.deepEqual(contract.requiredSourceRange(0,65),{
    start:0,end:59,lookaheadFrames:0,tailFrames:0
  });
});
function wav(){
  const a=new ArrayBuffer(48),d=new DataView(a),tag=(p,s)=>{for(let i=0;i<s.length;i++)d.setUint8(p+i,s.charCodeAt(i));};
  tag(0,"RIFF");d.setUint32(4,40,true);tag(8,"WAVE");tag(12,"fmt ");d.setUint32(16,16,true);
  d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,sr,true);d.setUint32(28,sr*2,true);
  d.setUint16(32,2,true);d.setUint16(34,16,true);tag(36,"data");d.setUint32(40,4,true);
  d.setInt16(44,16384,true);d.setInt16(46,-16384,true);return new Blob([a]);
}
test("local WAV reads original PCM with budget and invalid-file rejection",async()=>{
  const x=await readLocalWav(wav());
  assert.deepEqual(Array.from(x.channels[0]),[.5,-.5]);
  assert.equal(x.originalSampleRate,sr);
  await assert.rejects(readLocalWav(wav(),{maxBytes:4}),/budget/);
  await assert.rejects(readLocalWav(new Blob(["bad"])));
});

import {extractIRWindow} from "../src/ir-window.mjs";
test("IR window keeps natural attenuation, stereo and signed placement",async()=>{
  const ir={sampleRate:sr,origin:0,channels:[Float32Array.of(1,.5,.1,.05),Float32Array.of(-1,-.5,-.1,-.05)]};
  const input={sampleRate:sr,origin:0,channels:[Float32Array.of(1)]};
  const early=extractIRWindow(ir,{start:0,duration:2/sr});
  const late=extractIRWindow(ir,{start:2/sr,duration:2/sr});
  assert.deepEqual(Array.from(late.channels[0]),Array.from(ir.channels[0].slice(2)));
  assert.ok(Math.abs(late.channels[0][0]/early.channels[0][0]-.1)<1e-7);
  assert.equal(late.channels[1][0],-late.channels[0][0]);
  const c=await prepareComparison(input,ir,{predelay:-1/sr,renderMono:mono,irWindow:{start:2/sr,duration:2/sr}});
  const wet=c.select("ir-window",1,"wet"),offset=-1-c.interval.start;
  assert.deepEqual(Array.from(wet.channels[0].slice(offset,offset+2)),Array.from(late.channels[0]));
  assert.ok(wet.channels[0].slice(0,offset).every(v=>v===0));
  assert.ok(wet.channels[0].slice(offset+2).every(v=>v===0));
  assert.deepEqual(c.irWindow,{startFrame:2,endFrame:4,requestedFrames:2,truncated:false});
  assert.equal(extractIRWindow(ir,{start:3/sr,duration:4/sr}).range.truncated,true);
  assert.throws(()=>extractIRWindow(ir,{start:4/sr,duration:1/sr}),/範囲外/);
  assert.throws(()=>extractIRWindow(ir,{start:-1/sr,duration:1/sr}),/不正/);
});

test("IR window refresh reuses base signals and applies common RMS correction explicitly",async()=>{
  const x={sampleRate:sr,origin:0,channels:[Float32Array.of(1)]};
  const ir={sampleRate:sr,origin:0,channels:[Float32Array.of(1,1,.1,.1),Float32Array.of(-1,-1,-.1,-.1)]};
  const c=await prepareComparison(x,ir,{renderMono:mono,irWindow:{start:0,duration:2/sr}});
  const late=await c.withIRWindow({start:2/sr,duration:2/sr});
  for(const mode of ["dry","normal","reverse"])assert.equal(late.signals[mode],c.signals[mode]);
  assert.equal(late.irScale,1);
  const corrected=await late.withIRWindow({start:2/sr,duration:2/sr,calibration:"compensated"});
  assert.ok(Math.abs(corrected.irScale-Math.sqrt(.505)/.1)<1e-6);
  const l=corrected.signals["ir-window"].channels[0],r=corrected.signals["ir-window"].channels[1];
  assert.ok(l.every((v,i)=>v===-r[i]));
  const at=-corrected.interval.start;
  assert.ok(Math.abs(l[at]-Math.sqrt(.505))<1e-6);
  assert.ok(Math.abs(late.signals["ir-window"].channels[0][at]-.1)<1e-7);
  await assert.rejects(c.withIRWindow({start:9/sr,duration:1/sr}),/範囲外/);
  const weak={sampleRate:sr,channels:[Float32Array.of(1,1e-7,0)]};
  assert.equal(extractIRWindow(weak,{start:1/sr,duration:1/sr,calibration:"compensated"}).scale,8);
  const silent=extractIRWindow(weak,{start:2/sr,duration:1/sr,calibration:"compensated"});
  assert.equal(silent.scale,1);assert.equal(silent.channels[0][0],0);
});

test("IR spectral session preserves the common interval and other caches, with explicit correction",async()=>{
  const ir={sampleRate:sr,origin:0,channels:[Float32Array.of(1,1,.1,.1)]};
  const x={sampleRate:sr,origin:0,channels:[Float32Array.of(1)]};
  const c=await prepareComparison(x,ir,{renderMono:mono,predelay:-2/sr});
  assert.equal(c.signals["ir-spectral"],c.signals.normal);
  const frozen=await c.withIRSpectral({startFrame:2,speed:1,outputFrames:2,calibration:"compensated"});
  assert.equal(frozen.interval,c.interval);assert.equal(frozen.signals.dry,c.signals.dry);
  assert.equal(frozen.signals["ir-window"],c.signals["ir-window"]);
  assert.ok(Math.abs(frozen.irSpectralScale-Math.sqrt(.505)/.1)<1e-6);
  assert.equal(frozen.irSpectral.outputFrames,2);
  const window=await frozen.withIRWindow({start:1/sr,duration:1/sr});
  assert.equal(window.signals["ir-spectral"],frozen.signals["ir-spectral"]);
  await assert.rejects(window.withIRSpectral({outputFrames:0}),/正の有限/);
  await assert.rejects(window.withIRSpectral({startFrame:5}),/trajectory/);
  assert.equal(c.irSpectral.startFrame,0);
});

test("longer spectral kernel extends right edge without recomputing other caches",async()=>{
  const ir={sampleRate:sr,channels:[Float32Array.of(1,.5,.25,.125)]};
  const input={sampleRate:sr,origin:0,channels:[Float32Array.of(1,2)]};
  let calls=0;const renderMono=async(x,h)=>{calls++;return mono(x,h);};
  const c=await prepareComparison(input,ir,{predelay:-1/sr,renderMono});
  assert.equal(calls,3);
  const longer=await c.withIRSpectral({outputFrames:12});
  assert.equal(calls,4);
  assert.equal(longer.interval.start,c.interval.start);
  assert.equal(longer.interval.end,12);
  for(const mode of ["dry","normal","reverse","ir-window"]){
    const old=c.signals[mode].channels[0],next=longer.signals[mode].channels[0];
    assert.deepEqual(next.subarray(0,old.length),old);
    assert.ok(next.subarray(old.length).every(v=>v===0));
  }
  assert.equal(longer.signals["ir-spectral"].channels[0].length,longer.length);
  const shortened=await longer.withIRSpectral({outputFrames:2});
  assert.equal(shortened.interval,longer.interval);assert.equal(shortened.signals.normal,longer.signals.normal);
  const w=await shortened.withIRWindow({start:0,duration:2/sr});
  assert.equal(w.interval,longer.interval);assert.equal(w.signals["ir-spectral"],shortened.signals["ir-spectral"]);
  let called=false;
  await assert.rejects(w.withIRSpectral({outputFrames:1000000000},()=>{called=true;}),/PCM予算/);
  assert.equal(called,false);
  assert.equal(c.signals.normal.channels[0].length,c.length);
});

test("selected finite comparison renders only the requested Wet and shares Dry across modes",async()=>{
  const input={sampleRate:sr,origin:0,channels:[Float32Array.of(1,2,-1)]};
  const ir={sampleRate:sr,origin:0,channels:[Float32Array.of(.5,.25,.125,.0625)]};
  const settings={start:1/sr,duration:2/sr};
  const predelay=-1/sr,baseline=await prepareComparison(input,ir,{predelay,irWindow:settings,renderMono:mono});
  let calls=0;
  const renderMono=async(x,h)=>{calls++;return mono(x,h);};
  const normal=await prepareComparison(input,ir,{predelay,irWindow:settings,renderMono,requiredMode:"normal"});
  assert.equal(calls,1);
  assert.deepEqual(Object.keys(normal.signals).sort(),["dry","normal"]);
  assert.deepEqual(normal.timeline.start,baseline.timeline.start);
  assert.deepEqual(normal.timeline.end,baseline.timeline.end);
  assert.deepEqual(normal.signals.normal,baseline.signals.normal);
  assert.throws(()=>normal.select("reverse",1,"wet"),/未準備/);
  const reverse=await normal.withMode("reverse",settings);
  assert.equal(calls,2);
  assert.deepEqual(Object.keys(reverse.signals).sort(),["dry","reverse"]);
  assert.equal(reverse.signals.dry,normal.signals.dry);
  assert.deepEqual(reverse.signals.reverse,baseline.signals.reverse);
  const window=await reverse.withMode("ir-window",settings);
  assert.equal(calls,3);
  assert.deepEqual(window.signals["ir-window"],baseline.signals["ir-window"]);
  assert.equal(window.signals.dry,normal.signals.dry);
  const spectralBase=await window.withMode("ir-spectral",settings);
  assert.equal(calls,3,"no normal or window convolution before spectral kernel synthesis");
  assert.deepEqual(Object.keys(spectralBase.signals),["dry"]);
  const spectral=await spectralBase.withIRSpectral({startFrame:0,speed:1,outputFrames:4});
  assert.equal(calls,4);
  assert.deepEqual(spectral.signals["ir-spectral"],baseline.signals.normal);
  assert.equal(spectral.signals.dry,normal.signals.dry);
  const nextNormal=await spectralBase.withMode("normal",settings);
  assert.equal(calls,5);
  const sameNormal=await nextNormal.withIRWindow({start:0,duration:1/sr});
  assert.equal(calls,5,"non-selected IR window metadata does not render Wet");
  assert.equal(sameNormal.signals.normal,nextNormal.signals.normal);
  assert.deepEqual(normal.signals.normal,baseline.signals.normal,"old accepted session remains immutable");
  await assert.rejects(prepareComparison(input,ir,{predelay,renderMono,requiredMode:"reverse",maxBytes:4}),/予算/);
});

test("B bounded selected alignment preserves every finite sample and calibration without full padded arrays",async()=>{
  const rate=4,source={sampleRate:rate,origin:0,channels:[Float32Array.of(.12,-.3,.6,.71,-.11,.09)]};
  const ir={sampleRate:rate,origin:0,channels:[Float32Array.of(.11,.23,-.15),Float32Array.of(-.29,.32,.41)]};
  const irWindow={start:0,duration:.5};
  const materialize=async pcm=>{
    assert.equal(pcm.channels,undefined,"no full aligned array");
    assert.equal(typeof pcm.source.read,"function");
    const channels=Array.from({length:pcm.channelCount},()=>new Float32Array(pcm.sourceFrames));
    for(let start=0;start<pcm.sourceFrames;start+=3){
      const block=await pcm.source.read(start,Math.min(3,pcm.sourceFrames-start));
      assert.equal(block.startFrame,start);
      block.channels.forEach((c,i)=>channels[i].set(c,start));
    }
    return {origin:pcm.origin,sampleRate:pcm.sampleRate,channels};
  };
  for(const predelay of [-1,0,1]){
    const eager=await prepareComparison(source,ir,{predelay,irWindow,renderMono:mono});
    const normal=await prepareComparison(source,ir,{predelay,irWindow,renderMono:mono,requiredMode:"normal",boundedAlignment:true});
    assert.deepEqual(normal.interval,eager.interval);
    assert.deepEqual(await materialize(normal.signals.dry),eager.signals.dry);
    for(const mode of ["normal","reverse","ir-window"]){
      const session=mode==="normal"?normal:await normal.withMode(mode,irWindow);
      assert.equal(session.signals.dry,normal.signals.dry);
      assert.deepEqual(await materialize(session.signals[mode]),eager.signals[mode]);
      for(const wet of [0,.37,1]){
        const actual=await session.select(mode,wet);
        assert.deepEqual(await materialize(actual),{origin:eager.interval.start,sampleRate:rate,channels:eager.select(mode,wet).channels});
      }
      const dry=await session.select(mode,.37,"dry"),wet=await session.select(mode,.37,"wet");
      assert.equal(dry,session.signals.dry);assert.equal(wet,session.signals[mode]);
    }
    const opts={normalCalibration:"compensated",normalCalibrationFrame:5};
    const expected=eager.select("normal",.37,"mix",opts),actual=await normal.select("normal",.37,"mix",opts);
    assert.deepEqual(actual.normalWetCalibration,expected.normalWetCalibration);
    assert.deepEqual((await materialize(actual)).channels,expected.channels);
    const expectedSolo=eager.select("normal",1,"wet",opts),actualSolo=await normal.select("normal",1,"wet",opts);
    assert.equal(actualSolo.playbackGainScale,expectedSolo.playbackGainScale);
    const spectral=await (await normal.withMode("ir-spectral",irWindow)).withIRSpectral({startFrame:0,speed:1,outputFrames:8,fftFrames:1024,hopFrames:256});
    const full=await eager.withIRSpectral({startFrame:0,speed:1,outputFrames:8,fftFrames:1024,hopFrames:256});
    assert.deepEqual(spectral.interval,full.interval);
    assert.deepEqual(await materialize(spectral.signals.dry),full.signals.dry);
    assert.deepEqual(await materialize(spectral.signals["ir-spectral"]),full.signals["ir-spectral"]);
    assert.deepEqual(await materialize(normal.signals.dry),eager.signals.dry);
    const bundle={series:{source:{pcm:source,domain:"source",origin:0},dry:{pcm:normal.signals.dry,domain:"comparison",origin:normal.interval.start}}};
    const finite=await readSeries(bundle,"source",{start:1,frames:2}),bounded=await readSeries(bundle,"dry",{start:0,frames:2});
    assert.equal(describeSeries(bundle,"dry").bounded,true);
    finite.channels[0][0]=999;bounded.channels[0][0]=999;
    assert.equal(source.channels[0][1],Math.fround(-.3));
    assert.deepEqual((await materialize(normal.signals.dry)).channels,eager.signals.dry.channels);
    await assert.rejects(readSeries(bundle,"dry",{start:normal.length-1,frames:2}),/invalid bounded/);
  }
  await assert.rejects(prepareComparison(source,ir,{renderMono:mono,boundedAlignment:true}),/selected mode/);
  await assert.rejects(prepareComparison(source,ir,{renderMono:mono,boundedAlignment:true,requiredMode:"normal",maxBytes:4}),/予算/);
});

test("selected finite sessions allocate the IR window only for the selected window route",async()=>{
  const x={sampleRate:sr,channels:[Float32Array.of(1,.5)]};
  const samples=Float32Array.of(1,.5,.25,.125);
  const ir={sampleRate:sr,channels:[samples]};
  let copies=0;
  samples.slice=function(...args){copies++;return Float32Array.prototype.slice.apply(this,args);};
  const settings={start:1/sr,duration:2/sr};
  const session=await prepareComparison(x,ir,{renderMono:mono,requiredMode:"normal",boundedAlignment:true,irWindow:settings});
  assert.equal(copies,0);
  assert.deepEqual(session.irWindow,{startFrame:1,endFrame:3,requestedFrames:2,truncated:false});
  assert.equal(session.irWindowKernel,undefined);
  const selected=await session.withMode("ir-window",settings);
  assert.equal(copies,1);
  assert.deepEqual(Array.from(selected.irWindowKernel.channels[0]),[.5,.25]);
  const result=await selected.signals["ir-window"].read(0,selected.length);
  const expected=referenceConvolution(x.channels[0],Float32Array.of(.5,.25));
  assert.ok(result.channels[0].every((v,i)=>Math.abs(v-(expected.samples[i+selected.interval.start-expected.origin]??0))<1e-6));
});
