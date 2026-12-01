import {createIntegratedContinuousStream} from "./integrated-continuous.mjs";
import {SPEED_LIMIT} from "../shared/atf/source-timeline.mjs";

// Experimental sparse-contribution T3 audio-thread adapter. It consumes
// actual incoming PCM and accepted controls; no future clock schedule.
// The output is Wet only, delayed by fftFrames/2. A full consumer must
// align Dry to this latency and use the common final output protection.
class IntegratedStreamProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors(){
    return [
      {name:"rate",defaultValue:1,minValue:-SPEED_LIMIT,maxValue:SPEED_LIMIT,automationRate:"k-rate"},
      {name:"excitation",defaultValue:1,minValue:0,maxValue:1,automationRate:"k-rate"},
      {name:"running",defaultValue:0,minValue:0,maxValue:1,automationRate:"k-rate"}
    ];
  }
  constructor({processorOptions:{ir,inputChannels=1,...options}}){
    super();
    if(ir?.sampleRate!==sampleRate)throw RangeError("T3 IR must use the processing clock");
    this.inputChannels=inputChannels;
    this.stream=createIntegratedContinuousStream(ir,{...options,inputChannels});
    this.age=0;this.running=false;this.fault=null;
    this.port.onmessage=({data})=>{
      if(data?.type==="reset"){
        // Explicit reset is a history-destroying operation. Do not accept
        // it during an active transport or silently reset on overflow.
        if(this.running){this.port.postMessage({type:"reset-rejected",id:data.id,reason:"transport running"});return;}
        this.stream.reset();this.age=0;this.fault=null;
      }
      if(data?.type==="state"||data?.type==="reset")this.port.postMessage({type:"state",id:data.id,...this.snapshot()});
    };
  }
  snapshot(){
    return {running:this.running,age:this.age,fault:this.fault,stream:this.stream.state};
  }
  process(inputs,outputs,parameters){
    const output=outputs[0]??[],count=output[0]?.length??0;
    for(const channel of output)channel.fill(0);
    if(!count)return true;
    this.running=parameters.running[0]>=.5;
    if(!this.running||this.fault)return true;
    try{
      const input=inputs[0]??[];
      // A disconnected WebAudio input is defined silence, not a missing
      // source window. A connected input with invalid shape is an error.
      const pcm=input.length?input:Array.from({length:this.inputChannels},()=>new Float32Array(count));
      const rate=parameters.rate[0],clock=new Float64Array(count);
      let age=this.age;
      for(let i=0;i<count;i++){clock[i]=age;age+=rate;}
      const result=this.stream.process(pcm,clock,{excitation:parameters.excitation[0]>=.5});
      if(result.channels.length!==output.length)throw Error("T3 output channel mismatch");
      result.channels.forEach((channel,i)=>output[i].set(channel));
      this.age=age;
    }catch(error){
      // Fail closed, with the rejected block's receipt and retained history.
      // Never continue an apparently valid clock after dropping excitation.
      this.fault=String(error?.message??error);
      for(const channel of output)channel.fill(0);
      this.port.postMessage({type:"fault",atOutputFrame:currentFrame,...this.snapshot()});
    }
    return true;
  }
}
registerProcessor("rtr-integrated-stream",IntegratedStreamProcessor);
