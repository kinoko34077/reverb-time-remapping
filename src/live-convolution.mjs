import {validatePCM} from "./convolution.mjs";

// Keep each source/IR channel pair independent, matching the T2 reference.
// The graph does not own source transport or the destination's safety stage.
export function createLiveConvolutionGraph(ctx,{sourceChannels,ir,wet=.5,solo="mix",predelaySeconds=0,wetScale=1}={}){
  const kernel=validatePCM(ir);
  if(![1,2].includes(sourceChannels)||kernel.origin!==0||kernel.sampleRate!==ctx.sampleRate||
     !Number.isFinite(predelaySeconds)||predelaySeconds<0||predelaySeconds>60||
     !Number.isFinite(wetScale)||wetScale<0||wetScale>8)
    throw RangeError("音源とIRのチャンネルまたはサンプルレートが不正です");
  const count=Math.max(sourceChannels,kernel.channels.length);
  const input=ctx.createGain(),split=ctx.createChannelSplitter(sourceChannels);
  const merger=ctx.createChannelMerger(count),dry=ctx.createGain(),wetGain=ctx.createGain(),output=ctx.createGain();
  const delay=predelaySeconds?ctx.createDelay(Math.max(1,predelaySeconds+.01)):null;
  const nodes=[input,split,merger,dry,wetGain,output,...(delay?[delay]:[])];
  input.channelCount=sourceChannels;input.channelCountMode="explicit";
  input.connect(split);input.connect(dry);dry.connect(output);merger.connect(delay??wetGain);
  if(delay){delay.delayTime.value=predelaySeconds;delay.connect(wetGain);}
  wetGain.connect(output);
  for(let c=0;c<count;c++){
    const conv=ctx.createConvolver();conv.normalize=false;
    const samples=kernel.channels[kernel.channels.length===1?0:c];
    const buffer=ctx.createBuffer(1,samples.length,kernel.sampleRate);
    buffer.copyToChannel(samples,0);conv.buffer=buffer;
    split.connect(conv,sourceChannels===1?0:c,0);conv.connect(merger,0,c);nodes.push(conv);
  }
  const setMix=(value,solo="mix")=>{
    if(!Number.isFinite(value)||value<0||value>1||!["mix","dry","wet"].includes(solo))
      throw RangeError("無効な試聴比率");
    dry.gain.value=solo==="wet"?0:solo==="dry"?1:1-value;
    wetGain.gain.value=(solo==="dry"?0:solo==="wet"?1:value)*wetScale;
  };
  try{setMix(wet,solo);}catch(error){for(const node of nodes)node.disconnect();throw error;}
  function setExcitation(enabled,{immediate=false}={}){
    if(typeof enabled!=="boolean")throw TypeError("excitation requires boolean");
    const now=ctx.currentTime,level=enabled?1:0;
    input.gain.cancelScheduledValues(now);
    if(immediate)input.gain.setValueAtTime(level,now);
    else{
      // De-click only the input transition, not the existing Wet history.
      input.gain.setValueAtTime(input.gain.value,now);
      input.gain.linearRampToValueAtTime(level,now+.005);
    }
  }
  // A generated unit impulse is a new excitation, not a source seek.
  // Schedule at most one pulse per render quantum and bound outstanding
  // one-shot nodes; existing convolution history remains in the same graph.
  const pulses=new Set();let impulse=null,lastPulse=-Infinity;
  function triggerImpulse(){
    const now=ctx.currentTime;
    if(pulses.size>=8||now-lastPulse<128/ctx.sampleRate)return false;
    if(!impulse){impulse=ctx.createBuffer(1,1,ctx.sampleRate);impulse.getChannelData(0)[0]=1;}
    const node=ctx.createBufferSource();node.buffer=impulse;node.connect(input);
    pulses.add(node);node.onended=()=>{pulses.delete(node);node.disconnect();};
    try{node.start(now);lastPulse=now;return true;}
    catch(error){pulses.delete(node);node.disconnect();throw error;}
  }
  return {input,output,setMix,setExcitation,triggerImpulse,branches:Object.freeze({dry,wet:wetGain}),dispose(){
    for(const node of pulses){node.onended=null;try{node.stop();}catch{}node.disconnect();}
    pulses.clear();for(const node of nodes)node.disconnect();
  }};
}
