import test from "node:test";
import assert from "node:assert/strict";
import {measureSeries,measureSpectrogram} from "../src/audition/browser-backend.mjs";
import {createAuditionEngine} from "../src/audition/engine.mjs";
import {createComparisonTimeline} from "../src/comparison-timeline.mjs";

function harness({gateIR=false,sourceAxes=false,progressive=false,activate=async()=>{},timelineFor=()=>createComparisonTimeline({interval:{start:0,end:48000},sampleRate:48000})}={}){
  const routes=[],bundles=[],gates=[];
  const makeBundle=settings=>{
    const independentWet=["wet-buffer","wet-spectral"].includes(settings.strategy),integratedLive=settings.strategy==="integrated-live";
    const bundle={timeline:timelineFor(settings),independentWet,integratedLive,
      source:{sampleRate:48000,frames:48000},ir:{sampleRate:48000,frames:4800},series:{ir:{pcm:{sampleRate:48000,channels:[Float32Array.from({length:4800},(_,i)=>.5*Math.sin(2*Math.PI*750*i/48000))]},domain:"ir",origin:0}},progressive,disposed:false,
      async createRoute(mix,notify,options){
        const player={options,state:{position:0,running:false},disposed:false,volume:mix.gain,
          emitProgress(frame,extra={}){this.state.position=frame;notify({event:{type:"progress"},...extra});},
          setVolume(v){this.volume=v;},setLiveMix(wet,solo){if(!progressive)return false;this.liveMix={wet,solo};return true;},async seek(frame){this.state.position=frame;notify(this.state);},
          async play(){this.state.running=true;notify(this.state);return true;},
          async pause(){this.state.running=false;notify(this.state);},
          async stop(){this.state={position:0,running:false};notify(this.state);},
          dispose(){this.disposed=true;this.state.running=false;}};
        if(independentWet){
          player.state.axes={wet:{frame:0,speed:1,repeat:false,rangeStartFrame:0,rangeEndFrame:bundle.timeline.length,loopStyle:"repeat",returning:false}};
          player.configureAxis=async(axis,config)=>{
            assert.equal(axis,"wet");
            Object.assign(player.state.axes.wet,config);notify(player.state);
          };
        }
        if(sourceAxes){
          bundle.series.source={pcm:{sampleRate:48000,channels:[new Float32Array(48000)]},domain:"source",origin:0};
          if(independentWet)bundle.series.wet={pcm:{sampleRate:48000,channels:[new Float32Array(bundle.timeline.length)]},domain:"comparison",origin:bundle.timeline.start};
          if(settings.strategy==="normal"||independentWet){
            player.state.axes??={};
            player.state.axes.source={frame:0,speed:1,repeat:false,rangeStartFrame:0,rangeEndFrame:bundle.timeline.length,loopStyle:"repeat",returning:false};
            player.configureAxis=async(axis,config)=>{Object.assign(player.state.axes[axis],config);notify(player.state);};
            player.gestures=[];
            player.beginWaveGesture=name=>player.gestures.push([name,"begin"]);
            player.waveScrub=async(name,frame,speed,phase)=>{player.gestures.push([name,phase,frame,speed]);};
          }
        }
        if(integratedLive){
          player.state.integrated={rate:1,lastNonzero:1};
          player.setIntegratedRate=async rate=>{
            player.state.integrated.rate=rate;
            if(rate!==0)player.state.integrated.lastNonzero=rate;
            notify(player.state);
          };
        }
        routes.push(player);return player;
      },dispose(){this.disposed=true;}};
    bundles.push(bundle);return bundle;
  };
  const outputIntents=[];
  const backend={updateOutput:value=>outputIntents.push({...value}),activate,async prepare(settings,{signal}){
    if(settings.source.kind==="noise")throw Error("fixture failure");
    if(settings.source.kind==="saw"||gateIR&&settings.ir.kind==="delay")await new Promise(resolve=>gates.push(resolve));
    if(signal.aborted)throw Error("cancelled");
    return makeBundle(settings);
  },async dispose(){}};
  return {engine:createAuditionEngine({backend}),routes,bundles,gates,outputIntents};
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
    assert.equal((await e.reverb.editTargetTime({freeze:true})).status,"accepted");
    assert.equal((await e.reverb.setStrategy("ir-spectral")).status,"accepted");
    assert.equal((await e.reverb.editTargetTime({rate:-.5})).status,"accepted");
    assert.equal((await e.reverb.editTargetTime({freeze:true})).status,"accepted");
    assert.equal(e.getState().applied.materials.spectral.rate,0);
    assert.equal((await e.reverb.editTargetTime({freeze:false})).status,"accepted");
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

test("continuous wet applies only to live route, without replacing candidate",async()=>{
  for(const progressive of [false,true]){
    const {engine:e,bundles,routes}=harness({progressive});
    try{await e.transport.play();assert.equal(e.capabilities().liveWet,progressive);
      const first=await e.mix.setWetLive(.25);assert.equal(first.status,progressive?"accepted":"unsupported");
      assert.equal(e.getState().requested.mix.wet,progressive?.25:.5);assert.equal(e.getState().applied.mix.wet,progressive?.25:.5);
      if(progressive){await e.mix.setWetLive(.8);assert.deepEqual(routes[0].liveMix,{wet:.8,solo:"mix"});}
      assert.equal(bundles.length,1);assert.equal(routes.length,1);assert.equal(routes[0].disposed,false);
    }finally{await e.dispose();}
  }
});
test("bounded spectrogram uses applied PCM and matches spectrum measurement",async()=>{
  const {engine:e}=harness();try{await e.transport.play();
    const r=await e.analysis.readSpectrogram({series:"ir",start:0,end:4800,columns:8,columnStart:2,columnCount:3});
    assert.equal(r.status,"accepted");assert.equal(r.data.results.length,3);assert.equal(r.data.columnStart,2);
    for(const [i,result] of r.data.results.entries()){
      assert.equal(result.centerFrame,1500+i*600);const s=await e.analysis.readSpectrum({series:"ir",centerFrame:result.centerFrame});
      assert.deepEqual(result.db,s.data.db);assert.ok(Math.abs(result.db[32]+6.02)<.05);
    }
    assert.equal((await e.analysis.readSpectrogram({series:"ir",start:0,end:4800,columns:8,columnCount:5})).status,"failed");
    assert.equal((await e.analysis.readSpectrogram({series:"ir",start:0,end:4801,columns:8})).status,"failed");
  }finally{await e.dispose();}
});

test("ordinary IR controls choose the necessary finite strategy atomically",async()=>{
  const {engine:e,bundles,routes}=harness();
  try{
    await e.transport.play();
    const range={axis:"ir",sampleRate:48000,start:200,end:1200};
    assert.equal((await e.reverb.editTargetTime({range})).status,"accepted");
    assert.equal(bundles.length,2);assert.equal(routes.length,2);
    assert.equal(e.getState().applied.materials.strategy,"ir-window");
    assert.deepEqual(e.getState().applied.materials.range,range);
    const reference={axis:"ir",sampleRate:48000,frame:400};
    assert.equal((await e.reverb.editTargetTime({reference,rate:-.5,boundary:"repeat"})).status,"accepted");
    assert.equal(bundles.length,3);assert.equal(routes.length,3);
    const a=e.getState().applied.materials;
    assert.equal(a.strategy,"ir-spectral");assert.equal(a.spectral.reference,400);assert.equal(a.spectral.rate,-.5);assert.equal(a.spectral.boundary,"repeat");
    assert.deepEqual(a.range,range);
    assert.equal((await e.reverb.editTargetTime({reference:{...reference,frame:1500}})).status,"rejected");
    await e.reverb.editTargetTime({boundary:"zero"});
    assert.equal((await e.reverb.editTargetTime({reference:{...reference,frame:1500}})).status,"rejected");
    await e.reverb.editTargetTime({boundary:"repeat"});
    const before=e.getState().applied.revision;
    assert.equal((await e.reverb.editTargetTime({rate:1,freeze:true})).status,"rejected");
    assert.equal(e.getState().applied.revision,before);
    await e.reverb.editTargetTime({freeze:true});await e.reverb.editTargetTime({freeze:false});
    assert.equal(e.getState().applied.materials.spectral.rate,-.5);
    await e.reverb.setStrategy("reverse");assert.equal(e.capabilities().ordinaryIR,true);
    assert.equal((await e.reverb.editTargetTime({rate:1})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"ir-window");
    assert.deepEqual(e.getState().applied.materials.range,range);
  }finally{await e.dispose();}
});

test("ordinary target time intent keeps T2 placement and IR remapping distinct",async()=>{
  const {engine:e}=harness();
  try{
    await e.transport.play();
    assert.equal(e.capabilities().ordinaryDirection,true);
    assert.equal((await e.reverb.editTargetTime({direction:-1})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"reverse");
    assert.equal((await e.reverb.editTargetTime({rate:.5})).status,"unsupported");
    assert.equal((await e.reverb.editTargetTime({rate:1})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"normal");
    assert.equal((await e.reverb.editTargetTime({rate:-1})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"reverse");
    assert.equal((await e.reverb.editTargetTime({direction:1})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"normal");
    const range={axis:"ir",sampleRate:48000,start:200,end:1200};
    await e.reverb.editTargetTime({range});
    assert.equal(e.getState().applied.materials.strategy,"ir-window");
    await e.reverb.editTargetTime({direction:-1});
    assert.equal(e.getState().applied.materials.strategy,"reverse");
    assert.deepEqual(e.getState().applied.materials.range,range);
    await e.reverb.editTargetTime({range:{...range,start:0,end:4800}});
    assert.equal(e.getState().applied.materials.range,null);
    await e.reverb.editTargetTime({range});
    assert.equal(e.getState().applied.materials.strategy,"reverse");
    assert.deepEqual(e.getState().applied.materials.range,range);
    await e.reverb.editTargetTime({direction:1});
    assert.equal(e.getState().applied.materials.strategy,"ir-window");
    assert.deepEqual(e.getState().applied.materials.range,range);
    await e.reverb.editTargetTime({range:{...range,start:0,end:4800}});
    assert.equal(e.getState().applied.materials.strategy,"normal");
    assert.equal((await e.reverb.editTargetTime({rate:-.5})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"ir-spectral");
    assert.equal(e.capabilities().ordinaryDirection,false);
    assert.equal((await e.reverb.editTargetTime({freeze:true})).status,"accepted");
    assert.equal(e.getState().applied.materials.spectral.rate,0);
    assert.equal((await e.reverb.editTargetTime({direction:1})).status,"accepted");
    assert.equal(e.getState().applied.materials.spectral.rate,.5);
    assert.equal((await e.reverb.editTargetTime({direction:-1})).status,"accepted");
    assert.equal(e.getState().applied.materials.spectral.rate,-.5);
    assert.equal((await e.reverb.editTargetTime({rate:1})).status,"accepted");
    assert.equal(e.getState().applied.materials.strategy,"ir-spectral");
    assert.equal(e.getState().applied.materials.spectral.rate,1);
    const before=e.getState().applied.revision;
    assert.equal((await e.reverb.editTargetTime({direction:0})).status,"rejected");
    assert.equal((await e.reverb.editTargetTime({direction:1,rate:1})).status,"rejected");
    assert.equal(e.getState().applied.revision,before);
  }finally{await e.dispose();}
});

test("ordinary Wet and T3 direction restores nonunit magnitude without changing strategy",async()=>{
  for(const strategy of ["wet-buffer","wet-spectral","integrated-live"]){
    const {engine:e,routes}=harness();
    try{
      await e.transport.play();
      assert.equal((await e.reverb.setStrategy(strategy)).status,"accepted");
      const wet=strategy!=="integrated-live",owner=routes.at(-1),count=routes.length;
      const speed=()=>wet?owner.state.axes.wet.speed:owner.state.integrated.rate;
      assert.equal(e.capabilities().ordinaryDirection,false);
      for(const [patch,expected] of [[{rate:-.375},-.375],[{freeze:true},0],
        [{direction:1},.375],[{direction:-1},-.375],[{freeze:true},0],[{freeze:false},-.375],[{rate:1},1]]){
        assert.equal((await e.reverb.editTargetTime(patch)).status,"accepted",strategy);
        assert.equal(speed(),expected,strategy);
        assert.equal(e.getState().applied.materials.strategy,strategy);
        assert.equal(routes.length,count,"ordinary axis edit must not rebuild the route");
      }
      if(wet){
        // Requested normal does not make an applied Wet axis a T2 direction.
        const switching=e.reverb.setStrategy("normal");
        assert.equal(e.getState().requested.materials.strategy,"normal");
        assert.equal(e.getState().applied.materials.strategy,strategy);
        assert.equal(e.capabilities().ordinaryDirection,false);
        assert.equal((await switching).status,"accepted");
      }
    }finally{await e.dispose();}
  }
});

test("Wet axis survives an IR target round trip, but not an incompatible material or placement",async()=>{
  const {engine:e}=harness();
  try{
    await e.transport.play();await e.transport.pause();
    await e.reverb.setTarget("wet");
    const edit=p=>e.reverb.editTargetTime(p);
    const config={range:{axis:"wet",sampleRate:48000,start:1200,end:24000},reference:{axis:"wet",sampleRate:48000,frame:12000},rate:-.375,boundary:"pingpong"};
    assert.equal((await edit(config)).status,"accepted");
    await edit({freeze:true});
    const before=e.getState().transport.wet;
    await e.reverb.setTarget("ir");
    assert.equal(e.getState().transport.wet,null);
    assert.equal((await e.materials.selectSource({kind:"noise"})).status,"failed");
    e.cancel();
    await e.reverb.setTarget("wet");
    assert.deepEqual(e.getState().transport.wet,before);
    await edit({freeze:false});assert.equal(e.getState().transport.wet.speed,-.375);
    await e.reverb.setTarget("ir");await e.reverb.setTarget("wet");
    assert.equal(e.getState().transport.wet.frame,12000);
    await e.reverb.setTarget("ir");await e.transport.stop();await e.reverb.setTarget("wet");
    assert.equal(e.getState().transport.wet.speed,-.375);
    assert.equal(e.getState().transport.wet.frame,0);
    assert.equal(e.getState().transport.wet.rangeStartFrame,1200);
    await e.reverb.setTarget("ir");
    await e.reverb.setPlacement({frames:120,sampleRate:48000});
    await e.reverb.setTarget("wet");
    assert.equal(e.getState().transport.wet.speed,1);
    assert.equal(e.getState().transport.wet.repeat,false);
    await edit(config);await e.reverb.setTarget("ir");
    await e.materials.selectSource({kind:"sine"});
    await e.reverb.setTarget("wet");
    assert.equal(e.getState().transport.wet.speed,1);
    assert.equal(e.getState().transport.wet.repeat,false);
  }finally{await e.dispose();}
});

test("engine disposal mutes the output owner before blocked preparation finishes",async()=>{
  const {engine:e,gates,outputIntents}=harness();
  await e.transport.play();
  const pending=e.materials.selectSource({kind:"saw"});await tick();
  assert.equal(gates.length,1);
  assert.equal(outputIntents.at(-1).intent,"playing");
  const disposed=e.dispose();
  assert.deepEqual(outputIntents.at(-1),{intent:"stopped",running:false,pending:false});
  gates.shift()();
  assert.equal((await pending).status,"superseded");await disposed;
});

test("material preparation and Stop do not wait for playback permission",async()=>{
  const unlock=[];
  const {engine:e}=harness({activate:()=>new Promise(resolve=>unlock.push(resolve))});
  try{
    const play=e.transport.play();
    assert.equal(unlock.length,1);
    assert.ok(e.getState().pending.includes("playback-permission"));
    assert.equal((await e.materials.selectSource({kind:"sine"})).status,"accepted");
    assert.equal(e.getState().applied.materials.source.kind,"sine");
    assert.equal(e.getState().transport.running,false);
    assert.equal((await e.transport.stop()).status,"accepted");
    assert.equal((await play).status,"superseded");
    unlock.shift()();await tick();
    assert.equal(e.getState().transport.running,false);
    const retry=e.transport.play();unlock.shift()();
    assert.equal((await retry).status,"accepted");
    assert.equal(e.getState().transport.running,true);
  }finally{await e.dispose();}
});

test("accepted material changes retire only incompatible comparison slots",async()=>{
  const {engine:e,gates}=harness();
  try{
    await e.transport.play();
    await e.compare.save("A");await e.compare.save("B");
    await e.reverb.setStrategy("reverse");await e.mix.setWet(.3);
    assert.ok(e.compare.describe("A"));assert.ok(e.compare.describe("B"));
    const p=e.materials.selectSource({kind:"saw"});await tick();
    assert.ok(e.compare.describe("A"));e.cancel();gates.shift()();
    assert.equal((await p).status,"superseded");assert.ok(e.compare.describe("A"));
    assert.equal((await e.materials.selectSource({kind:"noise"})).status,"failed");
    assert.ok(e.compare.describe("B"));
    assert.equal((await e.compare.recall("A")).status,"accepted");
    assert.equal((await e.materials.selectSource({kind:"sine"})).status,"accepted");
    assert.equal(e.compare.describe("A"),null);assert.equal(e.compare.describe("B"),null);
    assert.equal((await e.compare.recall("A")).status,"rejected");
    await e.compare.save("A");await e.materials.selectIR({kind:"delay"});
    assert.equal(e.compare.describe("A"),null);
  }finally{await e.dispose();}
});
test("settled identical settings do not prepare, replace or advance applied revision",async()=>{
  const {engine:e,bundles,routes}=harness();
  try{
    await e.transport.play();await e.compare.save("A");
    const before=e.getState().applied.revision;
    const calls=[()=>e.materials.selectSource({kind:"piano-like"}),()=>e.materials.setSourceParams({}),
      ()=>e.materials.selectIR({kind:"dense"}),()=>e.reverb.setStrategy("normal"),
      ()=>e.reverb.setPlacement({frames:0,sampleRate:48000}),()=>e.mix.setWet(.5),
      ()=>e.mix.setSolo("mix"),()=>e.mix.setOutputGain(1),()=>e.mix.setBypass(false)];
    for(const call of calls)assert.equal((await call()).status,"accepted");
    assert.equal(bundles.length,1);assert.equal(routes.length,1);
    assert.equal(e.getState().applied.revision,before);assert.ok(e.compare.describe("A"));
    assert.equal((await e.retry()).status,"accepted");
    assert.equal(routes.length,2,"explicit retry still rebuilds the candidate");
    assert.equal((await e.materials.selectSource({kind:"noise"})).status,"failed");
    assert.equal((await e.materials.selectSource({kind:"noise"})).status,"failed","same failed request is not accepted as a no-op");
  }finally{await e.dispose();}
});

test("normal compensation uses the requested physical passage across signed coordinates and rates",async()=>{
  const {engine:e,routes}=harness({timelineFor:settings=>settings.strategy==="reverse"?
    createComparisonTimeline({interval:{start:-4800,end:48000},sampleRate:48000}):
    createComparisonTimeline({interval:{start:0,end:44100},sampleRate:44100})});
  try{
    await e.transport.play();await e.reverb.setStrategy("reverse");
    await e.transport.pause();
    await e.transport.seek({domain:"comparison",sampleRate:48000,frame:16800});
    assert.equal((await e.mix.setCalibration("compensated")).status,"accepted");
    assert.equal(routes.at(-1).options.normalCalibrationFrame,16800);
    assert.equal((await e.reverb.setStrategy("normal")).status,"accepted");
    assert.equal(routes.at(-1).options.normalCalibrationFrame,11025);
    assert.equal((await e.materials.selectSource({kind:"sine"})).status,"accepted");
    assert.equal(routes.at(-1).options.normalCalibrationFrame,0);
    await e.transport.stop();
    await e.mix.setWet(.4);
    assert.equal(routes.at(-1).options.normalCalibrationFrame,0);
  }finally{await e.dispose();}
});

test("comparison slot availability is published by the engine without an audio revision",async()=>{
  const {engine:e}=harness(),views=[];
  const stop=e.subscribe(s=>views.push(s));
  try{
    assert.deepEqual(views.at(-1).comparisonSlots,{A:false,B:false});
    await e.transport.play();const rev=e.getState().applied.revision;
    await e.compare.save("A");
    assert.deepEqual(views.at(-1).comparisonSlots,{A:true,B:false});
    assert.equal(views.at(-1).applied.revision,rev);
    views.at(-1).comparisonSlots.B=true;
    assert.deepEqual(e.getState().comparisonSlots,{A:true,B:false});
    await e.compare.save("B");
    assert.deepEqual(views.at(-1).comparisonSlots,{A:true,B:true});
    await e.materials.selectSource({kind:"sine"});
    assert.deepEqual(views.at(-1).comparisonSlots,{A:false,B:false});
  }finally{stop();await e.dispose();}
});

test("transport progress subscription avoids full material snapshots without changing the default subscription",async()=>{
  const {engine:e,routes}=harness(),full=[],view=[],clock=[];
  const stopFull=e.subscribe(s=>full.push(s)),stopView=e.subscribe(s=>view.push(s),{onProgress:t=>clock.push(t)});
  try{
    await e.transport.play();
    const before=view.length,fullBefore=full.length,owner=routes.at(-1);
    owner.emitProgress(1200);owner.emitProgress(1400);
    assert.equal(view.length,before);assert.equal(full.length,fullBefore+2);
    assert.deepEqual(clock.map(t=>t.position.frame),[1200,1400]);
    assert.equal(full.at(-1).transport.position.frame,1400);
    assert.equal(full.at(-1).requested.materials.source.kind,"piano-like");
    stopFull();owner.emitProgress(1500);
    assert.equal(clock.at(-1).position.frame,1500);
    assert.equal(view.length,before);
    owner.state.running=false;owner.emitProgress(1600);
    assert.equal(clock.at(-1).running,false);
    owner.emitProgress(1600,{error:"fixture transport fault"});
    assert.equal(view.at(-1).error.reason,"fixture transport fault");
    assert.equal(clock.at(-1).position.frame,1600);
    await e.compare.save("B");assert.equal(view.at(-1).comparisonSlots.B,true);
    assert.equal(e.getState().transport.position.frame,1600);
  }finally{stopFull();stopView();await e.dispose();}
});


test("source settings survive absent-axis routes and failed candidates, then reset on accepted source change",async()=>{
  const {engine:e}=harness({sourceAxes:true,timelineFor:settings=>createComparisonTimeline({interval:{start:settings.strategy==="reverse"?-4800:0,end:48000},sampleRate:48000})});
  try{
    await e.transport.play();
    await e.transport.setLoop({domain:"source",sampleRate:48000,start:500,end:4000,boundary:"pingpong"});
    await e.transport.setSpeed(-.5);
    await e.reverb.setStrategy("reverse");
    assert.equal(e.getState().transport.source,null);
    assert.equal((await e.materials.selectSource({kind:"noise"})).status,"failed");
    e.cancel();
    assert.equal((await e.reverb.setStrategy("normal")).status,"accepted");
    const restored=e.getState().transport.source;
    assert.equal(restored.speed,-.5);assert.equal(restored.boundary,"pingpong");
    assert.equal(restored.start,500);assert.equal(restored.end,4000);
    await e.reverb.setStrategy("reverse");await e.transport.stop();
    await e.reverb.setStrategy("normal");
    assert.equal(e.getState().transport.source.speed,-.5);
    await e.materials.selectSource({kind:"sine"});
    assert.equal(e.getState().transport.source.speed,1);
    assert.equal(e.getState().transport.source.boundary,"zero");
  }finally{await e.dispose();}
});

test("one axis gesture queue coalesces movement, fences stale coordinates, and transfers ownership",async()=>{
  const {engine:e,routes}=harness({sourceAxes:true,timelineFor:()=>createComparisonTimeline({interval:{start:-4800,end:48000},sampleRate:48000})});
  try{
    await e.transport.play();await e.reverb.setTarget("wet");
    const source=e.analysis.describe("source"),wet=e.analysis.describe("wet"),player=routes.at(-1);
    const a={gesture:1,sampleRate:source.sampleRate,seriesRevision:source.seriesRevision,frame:100,speed:-.5,phase:"move"};
    assert.equal((await e.transport.scrubSource({...a,seriesRevision:-1})).status,"rejected");
    const first=e.transport.scrubSource(a),middle=e.transport.scrubSource({...a,frame:200}),last=e.transport.scrubSource({...a,frame:300,phase:"release"});
    assert.equal((await first).status,"accepted");assert.equal((await middle).status,"superseded");assert.equal((await last).status,"accepted");
    assert.deepEqual(player.gestures,[["source","begin"],["source","move",4900,-.5],["source","move",5100,-.5],["source","release",5100,-.5]]);
    const b={gesture:1,sampleRate:wet.sampleRate,seriesRevision:wet.seriesRevision,frame:600,speed:.5,phase:"move"};
    assert.equal((await e.reverb.scrubWet(b)).status,"accepted");
    assert.deepEqual(player.gestures.slice(-3),[["source","cancel",undefined,0],["wet","begin"],["wet","move",600,.5]]);
    assert.equal((await e.transport.scrubSource({...a,phase:"cancel"})).status,"superseded");
    await e.transport.pause();
    assert.deepEqual(player.gestures.at(-1),["wet","cancel",undefined,0]);
  }finally{await e.dispose();}
});


test("same-source candidate preparation leaves applied source controls and gesture available",async()=>{
  const {engine:e,routes,gates}=harness({sourceAxes:true,gateIR:true});
  try{
    await e.transport.play();
    const change=e.materials.selectIR({kind:"delay"});await tick();
    assert.equal(e.getState().pending.includes("preparation"),true);
    assert.equal(e.capabilities().sourceSpeed,true);assert.equal(e.capabilities().liveSourceScrub,true);
    assert.equal((await e.transport.setLoop({domain:"source",sampleRate:48000,start:500,end:4000,boundary:"repeat"})).status,"accepted");
    assert.equal((await e.transport.setSpeed(-.5)).status,"accepted");
    const owner=routes.at(-1),source=e.analysis.describe("source"),input={gesture:1,sampleRate:source.sampleRate,seriesRevision:source.seriesRevision,frame:1000,speed:.5,phase:"move"};
    assert.equal((await e.transport.scrubSource(input)).status,"accepted");
    gates.shift()();assert.equal((await change).status,"accepted");
    assert.deepEqual(owner.gestures.at(-1),["source","cancel",undefined,0]);
    assert.equal(e.getState().transport.source.speed,-.5);
    assert.equal(e.getState().transport.source.start,500);
    const newSource=e.materials.selectSource({kind:"saw"});await tick();
    assert.equal(e.capabilities().sourceSpeed,false);
    assert.equal((await e.transport.setSpeed(0)).status,"unsupported");
    gates.shift()();
    assert.equal((await newSource).status,"accepted");
    assert.equal(e.getState().transport.source.speed,1);
  }finally{await e.dispose();}
});


test("returning to the source axis uses current passage for moving sources and preserves a fixed anchor",async()=>{
  const {engine:e,routes}=harness({sourceAxes:true,timelineFor:settings=>createComparisonTimeline({interval:{start:settings.strategy==="reverse"?-4800:0,end:48000},sampleRate:48000})});
  try{
    await e.transport.play();await e.transport.setSpeed(-.5);
    routes.at(-1).state.axes.source.frame=1000;
    await e.reverb.setStrategy("reverse");
    await e.transport.seek({domain:"comparison",sampleRate:48000,frame:6800});
    await e.reverb.setStrategy("normal");
    assert.equal(e.getState().transport.source.frame,2000,"moving source follows current physical passage");
    assert.equal(e.getState().transport.source.speed,-.5);
    await e.transport.setSpeed(0);
    await e.reverb.setStrategy("reverse");
    await e.transport.seek({domain:"comparison",sampleRate:48000,frame:9800});
    await e.reverb.setStrategy("normal");
    assert.equal(e.getState().transport.source.frame,2000,"fixed source retains its anchor");
    assert.equal(e.getState().transport.source.speed,0);
  }finally{await e.dispose();}
});

test("route handoff uses final accepted pause cursor after asynchronous candidate preparation",async()=>{
  const {engine:e,routes}=harness({sourceAxes:true,timelineFor:settings=>createComparisonTimeline({interval:{start:settings.strategy==="reverse"?-4800:0,end:48000},sampleRate:48000})});
  try{
    await e.transport.play();
    const old=routes.at(-1);
    old.state.position=1000;old.state.axes.source.frame=1000;
    const pause=old.pause.bind(old);
    old.pause=async()=>{old.state.position=2400;old.state.axes.source.frame=2400;await pause();};
    assert.equal((await e.reverb.setStrategy("reverse")).status,"accepted");
    assert.equal(e.getState().transport.position.frame,7200);
    assert.equal(e.getState().transport.running,true);
    assert.equal(old.disposed,true);
  }finally{await e.dispose();}
});

test("handoff snapshots final independent Wet and source return direction, without overriding fixed references",async()=>{
  const {engine:e,routes}=harness({sourceAxes:true});
  try{
    await e.transport.play();await e.reverb.setTarget("wet");
    const old=routes.at(-1);
    Object.assign(old.state.axes.source,{frame:1000,speed:-.5,repeat:true,rangeStartFrame:100,rangeEndFrame:4000,loopStyle:"pingpong"});
    Object.assign(old.state.axes.wet,{frame:3000,speed:.5,repeat:true,rangeStartFrame:100,rangeEndFrame:8000,loopStyle:"pingpong"});
    old.state.position=1000;
    const pause=old.pause.bind(old);
    old.pause=async()=>{old.state.position=1200;Object.assign(old.state.axes.source,{frame:1200,returning:true});Object.assign(old.state.axes.wet,{frame:3400,returning:true});await pause();};
    assert.equal((await e.reverb.setStrategy("wet-buffer")).status,"accepted");
    let s=e.getState().transport;
    assert.equal(s.source.frame,1200);assert.equal(s.source.returning,true);
    assert.equal(s.wet.frame,3400);assert.equal(s.wet.returning,true);
    await e.transport.setSpeed(0);await e.reverb.editTargetTime({freeze:true});
    const fixed=routes.at(-1),sourceFrame=fixed.state.axes.source.frame,wetFrame=fixed.state.axes.wet.frame;
    assert.equal((await e.reverb.setStrategy("wet-spectral")).status,"accepted");
    s=e.getState().transport;
    assert.equal(s.source.frame,sourceFrame);assert.equal(s.wet.frame,wetFrame);
  }finally{await e.dispose();}
});

test("failure during final cursor correction restores the last-good running route",async()=>{
  const {engine:e,routes,bundles}=harness();
  try{
    await e.transport.play();
    const old=routes.at(-1),pause=old.pause.bind(old),make=bundles[0].createRoute.bind(bundles[0]);
    old.state.position=100;
    bundles[0].createRoute=async(...args)=>{const next=await make(...args),seek=next.seek.bind(next);
      next.seek=async frame=>{if(frame===200)throw Error("final cursor failed");return seek(frame);};return next;};
    old.pause=async()=>{old.state.position=200;await pause();};
    assert.equal((await e.mix.setWet(.7)).status,"failed");
    assert.equal(e.getState().transport.running,true);assert.equal(e.getState().transport.position.frame,200);
    assert.equal(e.getState().applied.mix.wet,.5);assert.equal(old.disposed,false);
    assert.equal(routes.at(-1).disposed,true);
  }finally{await e.dispose();}
});

test("overlapping spectrogram windows share one bounded PCM read, without changing the measured FFT",async()=>{
  const sampleRate=48000,channels=[Float32Array.from({length:8192},(_,i)=>Math.sin(2*Math.PI*440*i/sampleRate))];
  const reads=[];
  const material={sampleRate,channels};
  const bounded={sampleRate,sourceFrames:8192,channelCount:1,maxReadFrames:65536,async read(start,frames){reads.push([start,frames]);return {startFrame:start,channels:channels.map(c=>c.subarray(start,start+frames))};}};
  const bundle=pcm=>({series:{wet:{pcm,domain:"comparison",origin:0}}});
  const args={start:0,end:8192,columns:32,columnStart:5,columnCount:4};
  const result=await measureSpectrogram(bundle(bounded),"wet",args);
  assert.equal(reads.length,1);
  for(const m of result.results)assert.deepEqual(m,await measureSeries(bundle(material),"wet",{centerFrame:m.centerFrame}));
  reads.length=0;
  const sparse=await measureSpectrogram(bundle(bounded),"wet",{start:0,end:8192,columns:3,columnCount:3});
  assert.equal(reads.length,3,"widely separated FFT windows must not read unused PCM gaps");
  assert.equal(sparse.results.length,3);
});
