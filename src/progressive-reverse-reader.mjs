import {createProgressivePCMCache} from "../shared/atf/progressive-source-cache.mjs";
import {createLiveConvolutionGraph} from "./live-convolution.mjs";
import {matchKernelSampleRate,sourcePriorityForCacheRank} from "./progressive-convolution.mjs";
import {validatePCM} from "./convolution.mjs";
import {createProgressiveSignedComparisonReader} from "./progressive-signed-reader.mjs";

function throwIfAborted(signal){
  if(signal?.aborted){const error=Error("Reverse PCM window decode aborted");error.name="AbortError";throw error;}
}

// Render only the Reverse output windows requested by the player. The signed
// output timeline is independent from the Source reader's zero-based frames.
export async function createProgressiveReversePCMReader(source,kernel,contract,{
  windowFrames=65_536,maxCachedWindows=2,maxReadFrames=source?.maxReadFrames??windowFrames*4,
  Context=globalThis.OfflineAudioContext,processingRate=source?.sampleRate,renderWindow:renderOverride
}={}){
  if(!source||typeof source.read!=="function"||!Number.isSafeInteger(source.sourceFrames)||source.sourceFrames<1||
     ![1,2].includes(source.channelCount)||!Number.isFinite(source.sampleRate)||source.sampleRate<=0||
     !Number.isFinite(processingRate)||processingRate<=0||
     contract?.mode!=="reverse"||contract.timeline?.sampleRate!==source.sampleRate||
     contract.sourceFrames!==source.sourceFrames)
    throw new RangeError("長尺Reverse readerの入力契約が不正です");
  const ir=validatePCM(kernel);
  if(ir.origin!==0)throw new RangeError("IRは0始点である必要があります");
  const resampled=await matchKernelSampleRate({sampleRate:source.sampleRate},ir,{Context});
  const amplitudeScale=processingRate/source.sampleRate;
  const matched={origin:0,sampleRate:source.sampleRate,
    channels:resampled.channels.map(channel=>amplitudeScale===1?channel:Float32Array.from(channel,sample=>sample*amplitudeScale))};
  const kernelFrames=matched.channels[0].length;
  if(contract.irFrames!==kernelFrames)throw new RangeError("Reverse IRと出力契約のframe数が一致しません");
  const reversed={origin:0,sampleRate:matched.sampleRate,
    channels:matched.channels.map(channel=>Float32Array.from(channel).reverse())};
  const channelCount=Math.max(source.channelCount,reversed.channels.length);

  async function render(startFrame,frameCount,{signal,priority=0}={}){
    throwIfAborted(signal);
    const required=contract.requiredSourceRange(startFrame,frameCount);
    const inputFrames=required.end-required.start;
    if(inputFrames<1)return Array.from({length:channelCount},()=>new Float32Array(frameCount));
    const input=Array.from({length:source.channelCount},()=>new Float32Array(inputFrames));
    for(let offset=0;offset<inputFrames;){
      throwIfAborted(signal);
      const count=Math.min(source.maxReadFrames??maxReadFrames,maxReadFrames,inputFrames-offset);
      const block=await source.read(required.start+offset,count,{priority:sourcePriorityForCacheRank(priority),signal});
      if(block?.startFrame!==required.start+offset||block.channels?.length!==source.channelCount||
         !block.channels.every(channel=>channel instanceof Float32Array&&channel.length===count))
        throw Error("Reverse source readerが要求範囲のPCMを返しませんでした");
      block.channels.forEach((channel,index)=>input[index].set(channel,offset));
      offset+=count;
    }
    throwIfAborted(signal);
    const request={input,required,frameCount,outputStart:contract.timeline.start+startFrame,
      delayFrames:contract.delayFrames,kernel:matched,reversedKernel:reversed,channelCount,signal};
    let rendered;
    if(renderOverride)rendered=await renderOverride(request);
    else{
      if(typeof Context!=="function")throw Error("長尺Reverseの有限window rendererが利用できません");
      const renderFrames=inputFrames+kernelFrames-1;
      const offline=new Context(channelCount,renderFrames,source.sampleRate);
      const inputBuffer=offline.createBuffer(source.channelCount,inputFrames,source.sampleRate);
      input.forEach((channel,index)=>inputBuffer.copyToChannel(channel,index));
      const graph=createLiveConvolutionGraph(offline,{sourceChannels:source.channelCount,ir:reversed,
        wet:1,solo:"wet"});
      const node=offline.createBufferSource();node.buffer=inputBuffer;node.connect(graph.input);
      graph.output.connect(offline.destination);node.start();
      try{
        const buffer=await offline.startRendering();
        const sourceOrigin=required.start+contract.delayFrames-(kernelFrames-1);
        const offset=request.outputStart-sourceOrigin;
        rendered=Array.from({length:channelCount},(_,channel)=>{
          const result=new Float32Array(frameCount),data=buffer.getChannelData(channel);
          for(let frame=0;frame<frameCount;frame++){
            const index=offset+frame;
            if(index>=0&&index<data.length)result[frame]=data[index];
          }
          return result;
        });
      }finally{graph.dispose();node.disconnect();}
    }
    throwIfAborted(signal);
    if(!Array.isArray(rendered)||rendered.length!==channelCount||
       !rendered.every(channel=>channel instanceof Float32Array&&channel.length===frameCount&&channel.every(Number.isFinite)))
      throw Error("長尺Reverse rendererが有限PCMを返しませんでした");
    return rendered;
  }

  const cache=createProgressivePCMCache({sourceFrames:contract.timeline.length,channelCount,
    windowFrames,maxCachedWindows,maxReadFrames,decodeWindow:render});
  const wet={sourceFrames:contract.timeline.length,channelCount,sampleRate:source.sampleRate,
    maxReadFrames,read:(start,count,options)=>cache.read(start,count,options),dispose:()=>cache.dispose()};
  const comparison=createProgressiveSignedComparisonReader(source,wet,{
    originFrame:contract.timeline.start,mix:1,solo:"wet",maxReadFrames});
  return Object.freeze({...comparison,windowFrames,stats:()=>cache.stats()});
}
