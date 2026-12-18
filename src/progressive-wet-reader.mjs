import {createProgressivePCMCache} from "../shared/atf/progressive-source-cache.mjs";
import {createLiveConvolutionGraph} from "./live-convolution.mjs";
import {validatePCM} from "./convolution.mjs";
import {matchKernelSampleRate,splitPredelay,readConvolutionInput,throwIfAborted} from "./progressive-convolution.mjs";

const SOURCE_PRIORITY_BY_CACHE_RANK=Object.freeze({0:"background",2:"playback",3:"scrub"});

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
  const {delayFrames,virtualDelay,renderedDelayFrames,renderedDelaySeconds}=splitPredelay(predelaySeconds,source.sampleRate);
  const outputFrames=source.sourceFrames+matched.channels[0].length-1+delayFrames;
  if(!Number.isSafeInteger(outputFrames)||outputFrames<source.sourceFrames)
    throw new RangeError("Wet参照の出力範囲が不正です");

  async function renderWindow(start,length,{signal:abortSignal,priority=0}={}){
    throwIfAborted(abortSignal);
    const result=Array.from({length:channels},()=>new Float32Array(length));
    const inputStart=Math.max(0,start-delayFrames-(matched.channels[0].length-1));
    const inputEnd=Math.min(source.sourceFrames,start+length-delayFrames);
    if(inputEnd<=inputStart)return result;
    const inputFrames=inputEnd-inputStart;
    // Causal convolution needs no output beyond the requested window.
    const offset=start-inputStart-virtualDelay;
    const naturalEnd=inputFrames+matched.channels[0].length-1+renderedDelayFrames;
    const renderFrames=Math.min(naturalEnd,offset+length);
    if(!Number.isSafeInteger(renderFrames)||renderFrames<1)throw RangeError("Wet参照の計算範囲が不正です");
    const offline=new Context(channels,renderFrames,source.sampleRate);
    // Keep Source cache priority unchanged. Only a real Wet scrub may
    // preempt playback; cancellation does not dispose a borrowed Source.
    const input=await readConvolutionInput(offline,source,inputStart,inputFrames,{
      blockLimit:source.maxReadFrames??windowFrames*4,priority:SOURCE_PRIORITY_BY_CACHE_RANK[priority]??"background",
      signal:abortSignal,errorMessage:"Wet参照のSource PCM範囲が不正です"});
    throwIfAborted(abortSignal);
    const graph=createLiveConvolutionGraph(offline,{sourceChannels:source.channelCount,ir:matched,
      wet:1,solo:"wet",predelaySeconds:renderedDelaySeconds});
    const node=offline.createBufferSource();node.buffer=input;node.connect(graph.input);graph.output.connect(offline.destination);node.start();
    try{
      const rendered=await offline.startRendering();
      throwIfAborted(abortSignal);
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
