import test from "node:test";
import assert from "node:assert/strict";
import {createSpectralTimePitch} from "../shared/atf/source-spectral.mjs";
import {createSourcePCMRenderer} from "../shared/atf/source-pcm-renderer.mjs";

// Diagnostic only. Do not treat a finite/nonmissing measurement as pitch
// acceptance. The independent real-entry stereo assertion remains binding.
test("BB04 measures the pinned ATF PV for independent and coherent stereo",()=>{
  const sr=48000,n=131072,center=65536,count=16384;
  const models=[
    ["independent",440,660,1],["right-only",0,660,1],
    ["coherent",440,440,1],["antiphase",440,440,-1]
  ];
  const results=[];
  const tone=(hz,i)=>hz?.2*Math.sin(2*Math.PI*hz*i/sr):0;
  const round=x=>Number(x.toFixed(6));
  const rms=x=>Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length);
  function projection(x,hz){
    let r=0,j=0,energy=0;
    for(let i=0;i<x.length;i++){
      const v=x[i]*(.5-.5*Math.cos(2*Math.PI*i/(x.length-1)));
      const p=2*Math.PI*hz*i/sr;r+=v*Math.cos(p);j+=v*Math.sin(p);energy+=v*v;
    }
    return energy>1e-18?Math.hypot(r,j)/Math.sqrt(energy*x.length):0;
  }
  for(const [kind,left,right,polarity] of models){
    const source=[Float32Array.from({length:n},(_,i)=>tone(left,i)),
      Float32Array.from({length:n},(_,i)=>polarity*tone(right,i))];
    for(const speed of [.5,-.5,0,1]){
      const renderer=createSourcePCMRenderer({sourceFrames:n,sourceSampleRate:sr,outputSampleRate:sr,channelCount:2,startFrame:center,speed});
      renderer.installWindow(32768,source.map(ch=>ch.slice(32768,98304)));
      const pv=createSpectralTimePitch({sourceSampleRate:sr,outputSampleRate:sr,channelCount:2,phaseLock:true});
      const output=[new Float32Array(count),new Float32Array(count)];
      let missing=0;
      for(let i=0;i<count;i+=128){
        const block=[new Float32Array(128),new Float32Array(128)];
        missing+=renderer.renderSpectral(block,pv);
        for(let c=0;c<2;c++)output[c].set(block[c],i);
      }
      const body=output.map(ch=>ch.subarray(4096));
      assert.ok(body.every(ch=>ch.every(Number.isFinite)));
      const r=body.map(rms);
      const correlation=r[0]&&r[1]?body[0].reduce((s,v,i)=>s+v*body[1][i],0)/(body[0].length*r[0]*r[1]):0;
      const channels=body.map((ch,c)=>{
        const projections=Object.fromEntries([220,330,440,660,880,990].map(hz=>[hz,round(projection(ch,hz))]));
        let strongest={hz:0,projection:0};
        for(let hz=200;hz<=1000;hz+=5){
          const value=projection(ch,hz);
          if(value>strongest.projection)strongest={hz,projection:value};
        }
        return {rms:round(r[c]),projections,strongest:{hz:strongest.hz,projection:round(strongest.projection)}};
      });
      const identityError=speed===1?Math.max(...output.map((ch,c)=>ch.reduce((max,v,i)=>Math.max(max,Math.abs(v-source[c][center+i])),0))):null;
      results.push({kind,speed,missing,end:renderer.timeline.state.sourceFrame,channels,correlation:round(correlation),identityError});
    }
  }
  console.log("BB04_PINNED_STEREO_PV_DIAGNOSTIC",JSON.stringify(results));
  assert.ok(results.every(r=>r.missing===0),"diagnostic source window covers all cases");
  assert.ok(results.filter(r=>r.speed===1).every(r=>r.identityError<1e-5),"neutral identity remains distinct");
});
