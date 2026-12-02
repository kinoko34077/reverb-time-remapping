import {createProgressivePCMCache} from "../shared/atf/progressive-source-cache.mjs";
import {createLiveConvolutionGraph} from "./live-convolution.mjs";
import {validatePCM} from "./convolution.mjs";
import {matchKernelSampleRate} from "./progressive-convolution.mjs";

const SOURCE_PRIORITY_BY_CACHE_RANK=Object.freeze({0:"background",2:"playback",3:"scrub"});

function throwIfAborted(signal){
  if(signal?.aborted){
    const error=Error("PCM window decode aborted");
    error.name="AbortError";
    throw error;
  }
}

// Wet PCM is rendered only for requested source-time windows. The shared ATF
// cache bounds resident output PCM; the input remains the original bounded reader.
export async function createProgressiveWetPCMReader(source,kernel,{predelaySeconds=0,processingRate=source?.sampleRate,
  windowFrames=65_536,maxCachedWindows=2,maxReadFrames=source?.maxReadFrames??windowFrames*4,
  Context=globalThis.OfflineAudioContext}={}){
  if(!source||typeof source.read!=="function"||!Number.isSafeInteger(source.sourceFrames)||
     source.sourceFrames<1||![1,2].includes(source.channelCount)||
     !Number.isFinite(source.sampleRate)||source.sampleRate<=0||
     !Number.isFinite(processingRate)||processingRate<=0||
     !Number.isFinite(predelaySeconds)||predelaySeconds<0||predelaySeconds>60)
    throw new RangeError("長尺Wet参照の素材情報またはPredelayが不正です");
  const ir=validatePCM(kernel);
  if(ir.origin!==0)throw new RangeError("IRは0始点である必要があります");
  const resampled=await matchKernelSampleRate({sampleRate:source.sampleRate},ir,{Context});
  const amplitudeScale=processingRate/source.sampleRate;
  const matched={...resampled,channels:resampled.channels.map(channel=>
    amplitudeScale===1?channel:Float32Array.from(channel,sample=>sample*amplitudeScale))};
  const channels=Math.max(source.channelCount,matched.channels.length);
  const exactDelay=predelaySeconds*source.sampleRate;
  const delayFrames=Math.round(exactDelay);
  // T2 integer placement is a coordinate translation, not extra PCM.
  // Keep the existing fractional-delay DSP when the caller actually
  // requests a noninteger value; tolerate only floating representation error.
  const virtualDelay=Math.abs(exactDelay-delayFrames)<=Number.EPSILON*Math.max(1,exactDelay)*4?delayFrames:0;
  const renderedDelayFrames=delayFrames-virtualDelay;
  const renderedDelaySeconds=virtualDelay?0:predelaySeconds;
  const outputFrames=source.sourceFrames+matched.channels[0].length-1+delayFrames;
  if(!Number.isSafeInteger(outputFrames)||outputFrames<source.sourceFrames)
    throw new RangeError("Wet参照の出力範囲が不正です");

  async function renderWindow(start,length,{signal:abortSignal,priority=0}={}){
    throwIfAborted(abortSignal);
    const result=Array.from({length:channels},()=>new Float32Array(length));
    const inputStart=Math.max(0,start-delayFrames-(matched.channels[0].length-1));
    const inputEnd=Math.min(source.sourceFrames,start+length-delayFrames);
    if(inputEnd<=inputStart)return result;
    const inputChannels=Array.from({length:source.channelCount},()=>new Float32Array(inputEnd-inputStart));
    const maxSourceRead=source.maxReadFrames??windowFrames*4;
    for(let offset=0;offset<inputEnd-inputStart;){
      const count=Math.min(maxSourceRead,inputEnd-inputStart-offset);
      // Keep the original Source cache's scheduling contract. Wet playback is
      // a playback read; only an actual Wet scrub should preempt playback.
      const sourcePriority=SOURCE_PRIORITY_BY_CACHE_RANK[priority]??"background";
      const read=await source.read(inputStart+offset,count,{priority:sourcePriority});
      if(read?.startFrame!==inputStart+offset||read.channels?.length!==source.channelCount||
         !read.channels.every(channel=>channel instanceof Float32Array&&channel.length===count))
        throw Error("Wet参照のSource PCM範囲が不正です");
      read.channels.forEach((channel,index)=>inputChannels[index].set(channel,offset));
      offset+=count;
    }
    throwIfAborted(abortSignal);
    const renderFrames=inputChannels[0].length+matched.channels[0].length-1+renderedDelayFrames;
    if(!Number.isSafeInteger(renderFrames)||renderFrames<1)throw RangeError("Wet参照の計算範囲が不正です");
    const offline=new Context(channels,renderFrames,source.sampleRate);
    const input=offline.createBuffer(source.channelCount,inputChannels[0].length,source.sampleRate);
    inputChannels.forEach((channel,index)=>input.copyToChannel(channel,index));
    const graph=createLiveConvolutionGraph(offline,{sourceChannels:source.channelCount,ir:matched,
      wet:1,solo:"wet",predelaySeconds:renderedDelaySeconds});
    const node=offline.createBufferSource();node.buffer=input;node.connect(graph.input);graph.output.connect(offline.destination);node.start();
    try{
      const rendered=await offline.startRendering();
      throwIfAborted(abortSignal);
      const offset=start-inputStart-virtualDelay;
      for(let channel=0;channel<channels;channel++){
        const data=rendered.getChannelData(channel);
        for(let frame=0;frame<length;frame++){
          const index=offset+frame;
          const value=index>=0&&index<data.length?data[index]:0;
          if(!Number.isFinite(value))throw RangeError("Wet参照に無効なPCMがあります");
          result[channel][frame]=value;
        }
      }
      return result;
    }finally{graph.dispose();node.disconnect();}
  }

  const cache=createProgressivePCMCache({sourceFrames:outputFrames,channelCount:channels,
    windowFrames,maxCachedWindows,maxReadFrames,decodeWindow:renderWindow});
  return Object.freeze({sourceFrames:outputFrames,channelCount:channels,
    sampleRate:source.sampleRate,windowFrames,maxReadFrames,
    read:(startFrame,frameCount,options)=>cache.read(startFrame,frameCount,options),
    stats:()=>cache.stats(),dispose:()=>cache.dispose()});
}
