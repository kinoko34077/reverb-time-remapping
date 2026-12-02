import {createIntegratedContinuousStream} from "./integrated-continuous.mjs";
import {SPEED_LIMIT,validatePlaybackSpeed} from "../shared/atf/source-timeline.mjs";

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
  constructor({processorOptions:{ir,inputChannels=1,sparseSource=null,...options}}){
    super();
    if(ir?.sampleRate!==sampleRate)throw RangeError("T3 IR must use the processing clock");
    this.inputChannels=inputChannels;
    this.stream=createIntegratedContinuousStream(ir,{...options,inputChannels});
    this.age=0;this.running=false;this.fault=null;
    this.source=sparseSource;this.rate=1;this.excitation=true;this.closed=false;this.eventIndex=0;
    this.outputChannels=Math.max(inputChannels,ir.channels.length);
    this.latency=this.stream.state.latencyFrames;
    this.dryDelay=sparseSource?Array.from({length:this.outputChannels},()=>new Float32Array(this.latency)):null;
    this.port.onmessage=({data})=>{
      if(data?.type==="dispose"){this.closed=true;this.running=false;this.stream.reset();return;}
      if(this.source&&data?.type==="control"){
        try{
          switch(data.op){
          case "play":if(this.fault)throw Error(this.fault);this.running=true;break;
          case "pause":this.running=false;break;
          case "rate":this.rate=validatePlaybackSpeed(data.value);break;
          case "excitation":if(typeof data.value!=="boolean")throw Error("invalid excitation");this.excitation=data.value;break;
          case "reset":
            if(this.running)throw Error("stop before reset");
            this.stream.reset();this.age=0;this.eventIndex=0;this.fault=null;this.dryDelay.forEach(c=>c.fill(0));break;
          default:throw Error("unknown T3 command");
          }
          this.port.postMessage({type:"accepted",id:data.id,...this.snapshot()});
        }catch(error){this.port.postMessage({type:"rejected",id:data.id,reason:String(error.message??error)});}
        return;
      }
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
    return {running:this.running,age:this.age,rate:this.rate,excitation:this.excitation,fault:this.fault,sourceFrame:this.source?Math.min(this.source.frames,this.stream.state.receivedFrames):null,stream:this.stream.state};
  }
  process(inputs,outputs,parameters){
    const output=outputs[0]??[],count=output[0]?.length??0;
    for(const bus of outputs)for(const channel of bus)channel.fill(0);
    if(this.closed)return false;
    if(!count)return true;
    if(!this.source)this.running=parameters.running[0]>=.5;
    if(!this.running||this.fault)return true;
    try{
      const input=inputs[0]??[];
      // A disconnected WebAudio input is defined silence, not a missing
      // source window. A connected input with invalid shape is an error.
      const start=this.stream.state.receivedFrames;
      const pcm=this.source?Array.from({length:this.inputChannels},()=>new Float32Array(count)):
        input.length?input:Array.from({length:this.inputChannels},()=>new Float32Array(count));
      if(this.source){
        const events=this.source.events;
        while(this.eventIndex<events.length&&events[this.eventIndex].frame<start+count){
          const event=events[this.eventIndex++],offset=event.frame-start;
          if(offset<0)throw Error("sparse input cursor discontinuity");
          event.samples.forEach((v,c)=>pcm[c][offset]=v);
        }
      }
      const rate=this.source?this.rate:parameters.rate[0],clock=new Float64Array(count);
      let age=this.age;
      for(let i=0;i<count;i++){clock[i]=age;age+=rate;}
      const excitation=this.source?this.excitation:parameters.excitation[0]>=.5;
      const result=this.stream.process(pcm,clock,{excitation});
      if(result.channels.length!==output.length)throw Error("T3 output channel mismatch");
      result.channels.forEach((channel,i)=>output[i].set(channel));
      if(this.source){
        const dry=outputs[1]??[];
        if(dry.length!==this.outputChannels)throw Error("T3 Dry channel mismatch");
        for(let c=0;c<dry.length;c++)for(let i=0;i<count;i++){
          const k=(start+i)%this.latency;
          dry[c][i]=this.dryDelay[c][k];
          this.dryDelay[c][k]=excitation?pcm[this.inputChannels===1?0:c][i]:0;
        }
      }
      this.age=age;
      if(this.source&&Math.floor(start/2048)!==Math.floor((start+count)/2048))
        this.port.postMessage({type:"progress",...this.snapshot()});
    }catch(error){
      // Fail closed, with the rejected block's receipt and retained history.
      // Never continue an apparently valid clock after dropping excitation.
      this.fault=String(error?.message??error);
      this.running=false;
      for(const bus of outputs)for(const channel of bus)channel.fill(0);
      this.port.postMessage({type:"fault",atOutputFrame:currentFrame,...this.snapshot()});
    }
    return true;
  }
}
registerProcessor("rtr-integrated-stream",IntegratedStreamProcessor);
