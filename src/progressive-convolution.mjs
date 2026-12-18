import {createLiveConvolutionGraph} from "./live-convolution.mjs";
import {validatePCM} from "./convolution.mjs";

// ATF cache decode priority is numeric; forward the corresponding source read priority.
const SOURCE_PRIORITY_BY_CACHE_RANK=Object.freeze({0:"background",2:"playback",3:"scrub"});
export const sourcePriorityForCacheRank=rank=>SOURCE_PRIORITY_BY_CACHE_RANK[rank]??"background";

export async function matchKernelSampleRate(ctx,kernel,{Context=globalThis.OfflineAudioContext}={}){
  const ir=validatePCM(kernel);
  if(ir.sampleRate===ctx.sampleRate)return ir;
  if(typeof Context!=="function")throw Error("IRのサンプルレート変換が利用できません");
  const frames=Math.max(1,Math.round(ir.channels[0].length*ctx.sampleRate/ir.sampleRate));
  const offline=new Context(ir.channels.length,frames,ctx.sampleRate);
  const input=offline.createBuffer(ir.channels.length,ir.channels[0].length,ir.sampleRate);
  ir.channels.forEach((channel,index)=>input.copyToChannel(channel,index));
  const source=offline.createBufferSource();source.buffer=input;source.connect(offline.destination);source.start();
  const rendered=await offline.startRendering();
  // An IR is a sampled convolution kernel, not an audio playback source.
  // Preserve its continuous-time area when the processing clock changes.
  const amplitudeScale=ctx.sampleRate/ir.sampleRate;
  return {origin:0,sampleRate:ctx.sampleRate,
    channels:Array.from({length:ir.channels.length},(_,index)=>
      Float32Array.from(rendered.getChannelData(index),sample=>sample*amplitudeScale))};
}

// Integer placement is a coordinate translation. Keep genuinely fractional
// placement on the native delay path, including the existing rounding rule.
export function splitPredelay(seconds,sampleRate){
  const exact=seconds*sampleRate,delayFrames=Math.round(exact);
  const virtualDelay=Math.abs(exact-delayFrames)<=Number.EPSILON*Math.max(1,exact)*4?delayFrames:0;
  return {delayFrames,virtualDelay,renderedDelayFrames:delayFrames-virtualDelay,
    renderedDelaySeconds:virtualDelay?0:seconds};
}

export function throwIfAborted(signal){
  if(signal?.aborted){
    const error=Error("PCM window decode aborted");
    error.name="AbortError";
    throw error;
  }
}

// Both bounded offline convolution routes already own a native input
// AudioBuffer. Fill it from the existing Source reader without a second
// whole-input Float32Array per channel. No graph is connected before success.
export async function readConvolutionInput(offline,source,start,frames,{blockLimit,priority,signal,errorMessage}){
  if(!Number.isSafeInteger(blockLimit)||blockLimit<1)throw RangeError(errorMessage);
  throwIfAborted(signal);
  const input=offline.createBuffer(source.channelCount,frames,source.sampleRate);
  for(let offset=0;offset<frames;){
    const count=Math.min(blockLimit,frames-offset);
    const range=await source.read(start+offset,count,{priority});
    throwIfAborted(signal);
    if(range?.startFrame!==start+offset||range.channels?.length!==source.channelCount||
       !range.channels.every(channel=>channel instanceof Float32Array&&channel.length===count))
      throw Error(errorMessage);
    range.channels.forEach((channel,index)=>input.copyToChannel(channel,index,offset));
    offset+=count;
  }
  return input;
}

export async function renderConvolutionHistory(ctx,source,kernel,targetFrame,{predelaySeconds=0,
  Context=globalThis.OfflineAudioContext}={}){
  const ir=validatePCM(kernel);
  if(!source||typeof source.read!=="function"||
     !Number.isSafeInteger(source.sourceFrames)||!Number.isInteger(source.channelCount)||
     ![1,2].includes(source.channelCount)||!Number.isFinite(source.sampleRate)||source.sampleRate<=0||
     !Number.isSafeInteger(targetFrame)||targetFrame<0||targetFrame>source.sourceFrames||
     !Number.isFinite(predelaySeconds)||predelaySeconds<0||predelaySeconds>60||
     ir.sampleRate!==ctx.sampleRate)
    throw new RangeError("畳み込み履歴の素材・座標が不正です");
  const {delayFrames,virtualDelay,renderedDelayFrames,renderedDelaySeconds}=splitPredelay(predelaySeconds,ctx.sampleRate);
  const tailFrames=ir.channels[0].length-1+delayFrames;
  if(targetFrame===0||tailFrames===0)return null;
  // The entire IR tail plus predelay is measured on the processing clock.
  // Convert that duration to source frames, rather than converting only the
  // predelay; the source can run at a different rate from the AudioContext.
  const historyFrames=Math.min(targetFrame,Math.ceil(tailFrames*source.sampleRate/ctx.sampleRate));
  if(historyFrames<1)return null;
  const startFrame=targetFrame-historyFrames;
  const historyOutputFrames=Math.max(1,Math.round(historyFrames*ctx.sampleRate/source.sampleRate));
  const renderFrames=historyOutputFrames+ir.channels[0].length-1+renderedDelayFrames;
  if(!Number.isSafeInteger(renderFrames)||renderFrames<1||typeof Context!=="function")
    throw Error("畳み込み履歴を有限PCMへ再構成できません");
  const offline=new Context(Math.max(source.channelCount,ir.channels.length),renderFrames,ctx.sampleRate);
  const input=await readConvolutionInput(offline,source,startFrame,historyFrames,{
    blockLimit:Math.max(1,source.maxReadFrames??source.windowFrames??65_536),priority:"playback",
    errorMessage:"逐次音源readerが畳み込み履歴を返しませんでした"});
  const graph=createLiveConvolutionGraph(offline,{sourceChannels:source.channelCount,ir,wet:1,
    predelaySeconds:renderedDelaySeconds});
  const inputNode=offline.createBufferSource();inputNode.buffer=input;
  inputNode.connect(graph.input);graph.output.connect(offline.destination);inputNode.start();
  try{
    const rendered=await offline.startRendering();
    // The returned tail still includes the complete pending history. For
    // integer delay, read the undelayed convolution at Hout-D; only the
    // missing negative portion is zero. No future source input is used.
    const offset=historyOutputFrames-virtualDelay;
    const channels=Array.from({length:Math.max(source.channelCount,ir.channels.length)},(_,index)=>{
      const data=rendered.getChannelData(index);
      if(offset>=0)return data.slice(offset,offset+tailFrames);
      const tail=new Float32Array(tailFrames);
      tail.set(data.subarray(0,tailFrames+offset),-offset);
      return tail;
    });
    if(!channels.every(channel=>channel.length===tailFrames&&channel.every(Number.isFinite)))throw RangeError("畳み込み履歴が有限PCMではありません");
    return {startFrame:targetFrame,sampleRate:ctx.sampleRate,channels};
  }finally{graph.dispose();inputNode.disconnect();}
}
