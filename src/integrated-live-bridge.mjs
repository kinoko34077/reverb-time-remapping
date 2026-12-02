import {validatePCM} from "./convolution.mjs";
import {createIntegratedStreamNode} from "./integrated-stream-node.mjs";
import {scrubGains} from "./scrub-pair.mjs";
import {validatePlaybackSpeed} from "../shared/atf/source-timeline.mjs";

// Exact sparse encoding, not threshold-based removal. One event per input
// frame, including independently nonzero stereo channels.
export const REPRESENTATIVE_EVENT_BUDGET=4;
export function encodeSparseSource(input,maxEvents=REPRESENTATIVE_EVENT_BUDGET){
  const x=validatePCM(input),events=[];
  if(!Number.isSafeInteger(maxEvents)||maxEvents<1)throw RangeError("invalid T3 event budget");
  for(let i=0;i<x.length;i++)if(x.channels.some(c=>c[i]!==0)){
    if(events.length===maxEvents)throw RangeError("T3 sparse event budget exceeded; dense input not yet supported");
    events.push({frame:i,samples:x.channels.map(c=>c[i])});
  }
  return {frames:x.length,channels:x.channels.length,events};
}
export async function createIntegratedLiveBridge(ctx,ir,sparseSource,{mix,solo,onEvent=()=>{},maxEvents=REPRESENTATIVE_EVENT_BUDGET}){
  const node=await createIntegratedStreamNode(ctx,ir,{inputChannels:sparseSource.channels,maxEvents,sparseSource});
  const dry=ctx.createGain(),wet=ctx.createGain(),[d,w]=scrubGains(mix,solo);
  dry.gain.value=d;wet.gain.value=w;node.connect(dry,1);node.connect(wet,0);
  let disposed=false,seq=0,latest={sourceFrame:0,running:false,ended:false},lastRate=1,
    state={running:false,age:0,rate:1,excitation:true,fault:null,sourceFrame:0,stream:{receivedFrames:0,outputThrough:-512,latencyFrames:512,retainedEvents:0,maxEvents}};
  const pending=new Map();
  const report=(type,data)=>{state=data;latest={sourceFrame:data.sourceFrame,running:data.running&&!data.fault,ended:false};
    if(data.rate!==0)lastRate=data.rate;
    onEvent({...latest,type,...(data.fault?{message:data.fault}:{})});
  };
  const rejectAll=error=>{for(const t of pending.values()){clearTimeout(t.timer);t.reject(error);}pending.clear();};
  node.port.onmessage=({data})=>{
    if(disposed)return;
    const t=pending.get(data.id);
    if(t){clearTimeout(t.timer);pending.delete(data.id);}
    if(data.type==="rejected"){t?.reject(Error(data.reason));return;}
    if(data.type==="fault"){
      report("fatal-error",data);rejectAll(Error(data.fault));return;
    }
    if(data.type==="accepted"||data.type==="progress"){report("progress",data);t?.resolve(latest);}
  };
  const processorError=()=>{if(disposed)return;state={...state,running:false,fault:"T3 processor failed"};report("fatal-error",state);rejectAll(Error(state.fault));};
  node.addEventListener("processorerror",processorError);
  function control(op,value){
    if(disposed)return Promise.reject(Error("T3 bridge disposed"));
    const id=++seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error("T3 control acknowledgement timeout"));},2500);
      pending.set(id,{resolve,reject,timer});
      try{node.port.postMessage({type:"control",id,op,value});}
      catch(error){clearTimeout(timer);pending.delete(id);reject(error);}
    });
  }
  function dispose(){
    if(disposed)return;disposed=true;
    rejectAll(Error("T3 bridge disposed"));node.removeEventListener("processorerror",processorError);
    try{node.port.postMessage({type:"dispose"});}catch{}
    node.port.onmessage=null;node.disconnect();dry.disconnect();wet.disconnect();
  }
  return {
    connect(destination){dry.connect(destination);wet.connect(destination);},
    async play(){await ctx.resume();return control("play");},pause:()=>control("pause"),
    seek(frame){if(frame!==0||state.running)throw Error("T3 seek requires stopped reset at frame zero");return control("reset");},
    setIntegratedRate:rate=>control("rate",validatePlaybackSpeed(rate)),
    async setExcitation(enabled){await control("excitation",enabled);return true;},
    setMix(mix,solo){const [d,w]=scrubGains(mix,solo);dry.gain.setTargetAtTime(d,ctx.currentTime,.005);wet.gain.setTargetAtTime(w,ctx.currentTime,.005);return true;},
    getBranchNodes:()=>({dry,wet}),dispose,
    get latest(){return latest;},
    get integrated(){return {rate:state.rate,lastNonzero:lastRate,age:state.age,outputFrames:Math.max(0,state.stream.outputThrough),
      receivedFrames:state.stream.receivedFrames,latencyFrames:state.stream.latencyFrames,retainedEvents:state.stream.retainedEvents,maxEvents:state.stream.maxEvents,fault:state.fault};},
    get excitation(){return {enabled:state.excitation,diverged:!state.excitation,history:"retained-contributions"};}
  };
}
