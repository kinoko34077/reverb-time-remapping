import {validatePCM} from "./convolution.mjs";

function validateReader(reader,label){
  if(!reader||typeof reader.read!=="function"||!Number.isSafeInteger(reader.sourceFrames)||
    reader.sourceFrames<1||![1,2].includes(reader.channelCount)||!Number.isFinite(reader.sampleRate)||reader.sampleRate<=0||
    reader.maxReadFrames!==undefined&&(!Number.isSafeInteger(reader.maxReadFrames)||reader.maxReadFrames<1))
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
    for(let offset=0;offset<to-from;){
      const count=Math.min(source.maxReadFrames??maxReadFrames,maxReadFrames,to-from-offset);
      const block=await source.read(from+offset,count,options);
      if(block?.startFrame!==from+offset||block.channels?.length!==source.channelCount||
        !block.channels.every(channel=>channel instanceof Float32Array&&channel.length===count))
        throw Error("signed Source readerが要求範囲のPCMを返しませんでした");
      channels.forEach((channel,index)=>channel.set(block.channels[Math.min(index,source.channelCount-1)],from-logicalStart+offset));
      offset+=count;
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
  const dry=createProgressiveShiftedSourceReader(source,{originFrame,outputFrames:sourceFrames,channelCount,maxReadFrames});
  let gains,disposed=false;
  const ensureLive=()=>{if(disposed)throw Error("signed comparison reader disposed");};
  const setMix=(value,nextSolo="mix",nextWetScale=wetScale)=>{
    ensureLive();
    if(!Number.isFinite(value)||value<0||value>1||!["mix","dry","wet"].includes(nextSolo)||
       !Number.isFinite(nextWetScale)||nextWetScale<0||nextWetScale>8)
      throw new RangeError("無効な試聴比率");
    gains=nextSolo==="dry"?[1,0]:nextSolo==="wet"?[0,1]:[1-value,value];wetScale=nextWetScale;return true;
  };
  setMix(mix,solo);
  function checkRead(startFrame,frameCount){
    ensureLive();validateRange({sourceFrames},startFrame,frameCount);
    if(frameCount>maxReadFrames)throw new RangeError("signed比較readerの要求が上限を超えています");
  }
  async function readWet(startFrame,frameCount,options){
    checkRead(startFrame,frameCount);
    const block=await wet.read(startFrame,frameCount,options);ensureLive();
    if(block?.startFrame!==startFrame||block.channels?.length!==wet.channelCount||
      !block.channels.every(channel=>channel instanceof Float32Array&&channel.length===frameCount))
      throw Error("signed Wet readerが要求範囲のPCMを返しませんでした");
    return block;
  }
  async function read(startFrame,frameCount,options={}){
    checkRead(startFrame,frameCount);
    // One immutable mix for this requested PCM window. A zero-gain branch
    // neither decodes Source nor renders Wet; explicit Wet inspection is separate.
    const [dryGain,wetGain]=gains,scale=wetScale;
    const wetBlock=wetGain!==0&&scale!==0?await readWet(startFrame,frameCount,options):null;
    if(!dryGain&&wetBlock&&wetGain===1&&scale===1&&wet.channelCount===channelCount){
      if(!wetBlock.channels.every(c=>c.every(Number.isFinite)))throw RangeError("signed比較readerに無効なPCMがあります");
      return wetBlock;
    }
    const output=dryGain!==0?(await dry.read(startFrame,frameCount,options)).channels:
      Array.from({length:channelCount},()=>new Float32Array(frameCount));
    ensureLive();
    for(let c=0;c<channelCount;c++){
      const w=wetBlock?.channels[Math.min(c,wet.channelCount-1)];
      for(let i=0;i<frameCount;i++){
        const sample=output[c][i]*dryGain+(w?(roundScaledWet?Math.fround(w[i]*scale)*wetGain:w[i]*wetGain*scale):0);
        if(!Number.isFinite(sample))throw RangeError("signed比較readerに無効なPCMがあります");
        output[c][i]=sample;
      }
    }
    return {startFrame,channels:output};
  }
  return Object.freeze({sourceFrames,channelCount,sampleRate:source.sampleRate,origin:originFrame,
    maxReadFrames,read,readWet,setMix,stats:()=>({wet:wet.stats?.()??null}),
    dispose(){if(disposed)return;disposed=true;wet.dispose?.();}});
}
