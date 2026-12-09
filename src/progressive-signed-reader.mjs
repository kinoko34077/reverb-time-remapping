import {validatePCM} from "./convolution.mjs";

function validateReader(reader,label){
  if(!reader||typeof reader.read!=="function"||!Number.isSafeInteger(reader.sourceFrames)||
    reader.sourceFrames<1||![1,2].includes(reader.channelCount)||!Number.isFinite(reader.sampleRate)||reader.sampleRate<=0)
    throw new TypeError(`${label}の逐次readerが不正です`);
}

function validateRange(reader,startFrame,frameCount){
  if(!Number.isSafeInteger(startFrame)||startFrame<0||!Number.isSafeInteger(frameCount)||frameCount<0||
    startFrame+frameCount>reader.sourceFrames)
    throw new RangeError("signed PCM範囲が不正です");
}

// Extend or truncate a bounded reader to a shared output interval. Samples
// beyond the wrapped output are silence, which keeps Dry reachable when a
// negative Predelay is longer than the rendered IR tail.
export function createProgressivePaddedReader(reader,{outputFrames,
  maxReadFrames=reader?.maxReadFrames??262_144}={}){
  validateReader(reader,"PCM");
  if(!Number.isSafeInteger(outputFrames)||outputFrames<1||!Number.isSafeInteger(maxReadFrames)||maxReadFrames<1)
    throw new RangeError("signed PCM出力範囲が不正です");
  async function read(startFrame,frameCount,options={}){
    validateRange({sourceFrames:outputFrames},startFrame,frameCount);
    if(frameCount>maxReadFrames)throw new RangeError("signed PCM読取が上限を超えています");
    const channels=Array.from({length:reader.channelCount},()=>new Float32Array(frameCount));
    const end=Math.min(reader.sourceFrames,startFrame+frameCount);
    if(end>startFrame){
      const block=await reader.read(startFrame,end-startFrame,options);
      if(block?.startFrame!==startFrame||block.channels?.length!==reader.channelCount||
        !block.channels.every(channel=>channel instanceof Float32Array&&channel.length===end-startFrame))
        throw Error("signed PCM readerが要求範囲のPCMを返しませんでした");
      block.channels.forEach((channel,index)=>channels[index].set(channel));
    }
    return {startFrame,channels};
  }
  return Object.freeze({sourceFrames:outputFrames,channelCount:reader.channelCount,sampleRate:reader.sampleRate,
    maxReadFrames,read,stats:()=>reader.stats?.()??null,dispose(){reader.dispose?.();}});
}

// Present a zero-based Source in a signed output-time frame space. Samples
// before Source time zero and after its end are silence; no whole-track PCM is
// materialized or retained here.
export function createProgressiveShiftedSourceReader(source,{originFrame,outputFrames,
  channelCount=source?.channelCount,maxReadFrames=source?.maxReadFrames??262_144}={}){
  validateReader(source,"Source");
  if(!Number.isSafeInteger(originFrame)||originFrame>0||!Number.isSafeInteger(outputFrames)||outputFrames<1||
    ![1,2].includes(channelCount)||channelCount<source.channelCount||
    !Number.isSafeInteger(maxReadFrames)||maxReadFrames<1)
    throw new RangeError("signed Source座標が不正です");
  async function read(startFrame,frameCount,options={}){
    validateRange({sourceFrames:outputFrames},startFrame,frameCount);
    if(frameCount>maxReadFrames)throw new RangeError("signed Source読取が上限を超えています");
    const channels=Array.from({length:channelCount},()=>new Float32Array(frameCount));
    const logicalStart=originFrame+startFrame,logicalEnd=logicalStart+frameCount;
    const from=Math.max(0,logicalStart),to=Math.min(source.sourceFrames,logicalEnd);
    if(to>from){
      const block=await source.read(from,to-from,options);
      if(block?.startFrame!==from||block.channels?.length!==source.channelCount||
        !block.channels.every(channel=>channel instanceof Float32Array&&channel.length===to-from))
        throw Error("signed Source readerが要求範囲のPCMを返しませんでした");
      const offset=from-logicalStart;
      channels.forEach((channel,index)=>channel.set(block.channels[Math.min(index,source.channelCount-1)],offset));
    }
    return {startFrame,channels};
  }
  return Object.freeze({sourceFrames:outputFrames,channelCount,sampleRate:source.sampleRate,
    origin:originFrame,maxReadFrames,read,dispose(){}});
}

// Finite PCM is immutable for the accepted session lifetime. The borrowed
// views below never escape the shifted reader: its returned windows own
// their samples. Extending the signed timeline reuses the original support.
export function createFiniteAlignedReader(signal,{start,end,channelCount,maxReadFrames=262_144}={}){
  const pcm=validatePCM(signal);
  const source={sourceFrames:pcm.length,channelCount:pcm.channels.length,
    sampleRate:pcm.sampleRate,maxReadFrames,
    async read(startFrame,frameCount){
      validateRange(this,startFrame,frameCount);
      return {startFrame,channels:pcm.channels.map(c=>c.subarray(startFrame,startFrame+frameCount))};
    }};
  function withInterval({start,end}){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>pcm.origin||
      end<pcm.origin+pcm.length||!Number.isSafeInteger(end-start))
      throw RangeError("interval must cover PCM");
    const reader=createProgressiveShiftedSourceReader(source,{
      originFrame:start-pcm.origin,outputFrames:end-start,channelCount,maxReadFrames});
    return Object.freeze({...reader,source:reader,origin:start,withInterval});
  }
  return withInterval({start,end});
}

// Mix a progressive Wet render with Source in a shared signed timeline. Wet
// frame zero is the earliest Wet output; Source is shifted by originFrame.
export function createProgressiveSignedComparisonReader(source,wet,{originFrame,mix=.5,solo="mix",wetScale=1,
  roundScaledWet=false,maxReadFrames=Math.min(source?.maxReadFrames??262_144,wet?.maxReadFrames??262_144)}={}){
  validateReader(source,"Source");validateReader(wet,"Wet");
  if(source.sampleRate!==wet.sampleRate||!Number.isSafeInteger(originFrame)||originFrame>0||
    !Number.isFinite(wetScale)||wetScale<0||wetScale>8||
    !Number.isSafeInteger(maxReadFrames)||maxReadFrames<1)
    throw new RangeError("signed比較readerの座標またはsample rateが不正です");
  const sourceFrames=wet.sourceFrames,channelCount=Math.max(source.channelCount,wet.channelCount);
  let gains;
  const setMix=(value,nextSolo="mix",nextWetScale=wetScale)=>{
    if(!Number.isFinite(value)||value<0||value>1||!["dry","wet","mix"].includes(nextSolo)||
       !Number.isFinite(nextWetScale)||nextWetScale<0||nextWetScale>8)
      throw new RangeError("無効な試聴比率");
    gains=nextSolo==="dry"?[1,0]:nextSolo==="wet"?[0,1]:[1-value,value];mix=value;solo=nextSolo;wetScale=nextWetScale;return true;
  };
  setMix(mix,solo);
  async function read(startFrame,frameCount,options={}){
    validateRange({sourceFrames},startFrame,frameCount);
    if(frameCount>maxReadFrames)throw new RangeError("signed比較readerの要求が上限を超えています");
    const wetBlock=await wet.read(startFrame,frameCount,options);
    if(wetBlock?.startFrame!==startFrame||wetBlock.channels?.length!==wet.channelCount||
      !wetBlock.channels.every(channel=>channel instanceof Float32Array&&channel.length===frameCount))
      throw Error("signed Wet readerが要求範囲のPCMを返しませんでした");
    const output=Array.from({length:channelCount},()=>new Float32Array(frameCount));
    const logicalStart=originFrame+startFrame,logicalEnd=logicalStart+frameCount;
    const from=Math.max(0,logicalStart),to=Math.min(source.sourceFrames,logicalEnd);
    let sourceBlock=null,sourceOffset=0;
    if(to>from){
      sourceBlock=await source.read(from,to-from,options);
      if(sourceBlock?.startFrame!==from||sourceBlock.channels?.length!==source.channelCount||
        !sourceBlock.channels.every(channel=>channel instanceof Float32Array&&channel.length===to-from))
        throw Error("signed Source readerが要求範囲のPCMを返しませんでした");
      sourceOffset=from-logicalStart;
    }
    const [dryGain,wetGain]=gains;
    for(let channel=0;channel<channelCount;channel++){
      const dry=sourceBlock?.channels[Math.min(channel,source.channelCount-1)];
      const wetChannel=wetBlock.channels[Math.min(channel,wet.channelCount-1)];
      for(let frame=0;frame<frameCount;frame++){
        const inputFrame=frame-sourceOffset;
        const drySample=dry&&inputFrame>=0&&inputFrame<dry.length?dry[inputFrame]:0;
        const sample=drySample*dryGain+(roundScaledWet?
          Math.fround(wetChannel[frame]*wetScale)*wetGain:wetChannel[frame]*wetGain*wetScale);
        if(!Number.isFinite(sample))throw RangeError("signed比較readerに無効なPCMがあります");
        output[channel][frame]=sample;
      }
    }
    return {startFrame,channels:output};
  }
  return Object.freeze({sourceFrames,channelCount,sampleRate:source.sampleRate,origin:originFrame,
    maxReadFrames,read,readWet:(start,count,options)=>wet.read(start,count,options),setMix,stats:()=>({wet:wet.stats?.()??null}),
    dispose(){wet.dispose?.();}});
}
