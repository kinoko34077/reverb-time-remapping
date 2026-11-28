import test from "node:test";
import assert from "node:assert/strict";
import {createIntegratedClockTrace} from "../src/integrated-clock-trace.mjs";
import {integratedRaw} from "./helpers/time-reference.mjs";

test("compact clock keeps decimal-speed hard boundaries exact across long spans",()=>{
  const frames=180*48_000;
  const clock=createIntegratedClockTrace([{start:0,end:frames,speed:"0.1"}]);
  assert.equal(clock.at(10),1);
  assert.equal(clock.ageAt(10,0),1);
  assert.equal(clock.at(frames),frames/10);
  assert.equal(clock.clockSamples,0);
});

test("clock age follows piecewise speed and applies seek at its boundary",()=>{
  const clock=createIntegratedClockTrace([
    {start:0,end:10,speed:"0.1"},
    {start:10,end:20,speed:"0.25",seek:"-2"},
    {start:20,end:30,speed:"0",seek:"3.5"}
  ]);
  assert.equal(clock.at(10),-1);
  assert.equal(clock.at(11),-0.75);
  assert.equal(clock.ageAt(11,9),-1.65);
  assert.equal(clock.at(20),5);
  assert.equal(clock.at(30),5);
  assert.equal(clock.ageAt(30,20),0);
});

test("decimal trace keeps the raw-oracle IR lower boundary consistent",()=>{
  const clock=createIntegratedClockTrace([{start:0,end:12,speed:"0.1"}]);
  const samples=Float64Array.from({length:12},(_,frame)=>clock.at(frame));
  const result=integratedRaw([1,...Array(11).fill(0)],[0,1,.5],samples,
    {range:{lo:1,hi:3,boundary:"zero"}});
  assert.equal(clock.ageAt(10,0),1);
  assert.equal(result.samples[10],1);
});

test("trace rejects gaps, malformed rates, unsafe frames and out-of-range queries",()=>{
  assert.throws(()=>createIntegratedClockTrace([{start:1,end:2,speed:"1"}],{origin:0}),/contiguous/);
  assert.throws(()=>createIntegratedClockTrace([{start:0,end:1,speed:"Infinity"}]),/must be finite/);
  const clock=createIntegratedClockTrace([{start:0,end:2,speed:"1"}]);
  assert.throws(()=>clock.at(3),/outside trace/);
  assert.throws(()=>clock.ageAt(1,Number.MAX_SAFE_INTEGER),/outside trace/);
});
