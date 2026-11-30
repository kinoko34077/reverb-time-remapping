import test from "node:test";
import assert from "node:assert/strict";
import {createAuditionEngine} from "../src/audition/engine.mjs";
import {createComparisonTimeline} from "../src/comparison-timeline.mjs";

function harness(){
  const routes=[],bundles=[],gates=[];
  const makeBundle=settings=>{
    const bundle={timeline:createComparisonTimeline({interval:{start:0,end:48000},sampleRate:48000}),
      source:{sampleRate:48000,frames:48000},ir:{sampleRate:48000,frames:4800},series:{},disposed:false,
      async createRoute(mix,notify){
        const player={state:{position:0,running:false},disposed:false,volume:mix.gain,
          setVolume(v){this.volume=v;},async seek(frame){this.state.position=frame;notify(this.state);},
          async play(){this.state.running=true;notify(this.state);return true;},
          async pause(){this.state.running=false;notify(this.state);},
          async stop(){this.state={position:0,running:false};notify(this.state);},
          dispose(){this.disposed=true;this.state.running=false;}};
        routes.push(player);return player;
      },dispose(){this.disposed=true;}};
    bundles.push(bundle);return bundle;
  };
  const backend={async activate(){},async prepare(settings,{signal}){
    if(settings.source.kind==="noise")throw Error("fixture failure");
    if(settings.source.kind==="saw")await new Promise(resolve=>gates.push(resolve));
    if(signal.aborted)throw Error("cancelled");
    return makeBundle(settings);
  },async dispose(){}};
  return {engine:createAuditionEngine({backend}),routes,bundles,gates};
}
const tick=()=>new Promise(r=>setImmediate(r));
test("headless actual state ownership, finite mix session reuse and comparison",async()=>{
  const {engine:e,bundles,routes}=harness();
  try{
    assert.equal((await e.transport.play()).status,"accepted");assert.equal(e.getState().transport.running,true);
    assert.equal((await e.transport.seek({domain:"comparison",sampleRate:48000,frame:1200})).status,"accepted");
    await e.compare.save("A");await e.mix.setWet(.7);assert.equal(bundles.length,1);
    assert.equal(e.getState().applied.mix.wet,.7);assert.equal(e.getState().transport.position.frame,1200);
    assert.equal(routes[0].disposed,true);assert.equal(bundles[0].disposed,false);
    await e.compare.recall("A");assert.equal(e.getState().applied.mix.wet,.5);
    const view=e.getState();view.requested.materials.source.params.frequency=9;
    assert.equal(e.getState().requested.materials.source.params.frequency,undefined);
    assert.equal((await e.reverb.freeze(true)).status,"unsupported");
    assert.equal((await e.reverb.setStrategy("ir-spectral")).status,"accepted");
    assert.equal((await e.reverb.setRate(-.5)).status,"accepted");
    assert.equal((await e.reverb.freeze(true)).status,"accepted");
    assert.equal(e.getState().applied.materials.spectral.rate,0);
    assert.equal((await e.reverb.freeze(false)).status,"accepted");
    assert.equal(e.getState().applied.materials.spectral.rate,-.5);
    await e.transport.stop();assert.equal(e.getState().transport.running,false);assert.equal(e.getState().transport.position.frame,0);
  }finally{await e.dispose();}
  assert.ok(routes.every(r=>r.disposed));assert.ok(bundles.every(b=>b.disposed));
});
test("pending material does not block volume or stop; latest and failed preserve accepted route",async()=>{
  const {engine:e,gates,routes}=harness();
  try{
    await e.transport.play();
    const pending=e.materials.selectSource({kind:"saw"});await tick();
    assert.equal(e.getState().transport.running,true);
    await e.mix.setOutputGain(.3);assert.equal(routes[0].volume,.3);
    await e.transport.stop();assert.equal(e.getState().transport.running,false);
    const latest=e.materials.selectSource({kind:"sine"});gates.shift()();
    assert.equal((await pending).status,"superseded");assert.equal((await latest).status,"accepted");
    assert.equal(e.getState().transport.running,false);assert.equal(e.getState().applied.mix.gain,.3);
    assert.equal((await e.materials.selectSource({kind:"noise"})).status,"failed");
    assert.equal(e.getState().applied.materials.source.kind,"sine");
    assert.equal(e.getState().requested.materials.source.kind,"noise");
    assert.equal(e.getState().error.scope,"preparation");
    assert.equal((await e.transport.play()).status,"accepted");assert.equal(e.getState().transport.running,true);
  }finally{await e.dispose();}
});
test("cancel drops late material and retains the active route",async()=>{
  const {engine:e,gates,routes}=harness();
  try{await e.transport.play();const p=e.materials.selectSource({kind:"saw"});await tick();
    e.cancel();gates.shift()();assert.equal((await p).status,"superseded");
    assert.equal(e.getState().requested.materials.source.kind,"piano-like");assert.equal(routes[0].disposed,false);
  }finally{await e.dispose();}
});
