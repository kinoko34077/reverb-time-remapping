// Shared comparison-level calibration. One coefficient for all channels,
// separate from source PCM, synthesis, mix and output safety.
export const CALIBRATION_MODES=Object.freeze(["natural","compensated"]);
export const MAX_CALIBRATION_GAIN=8;
export function validateCalibration(mode){
  if(!CALIBRATION_MODES.includes(mode))throw RangeError("音量補正方式が不正です");
  return mode;
}
export function pcmRMS(channels,start=0,end=channels?.[0]?.length){
  if(!Array.isArray(channels)||!channels.length||
     !channels.every(c=>c instanceof Float32Array&&c.length===channels[0].length)||
     !Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
     start<0||end<=start||end>channels[0].length)throw RangeError("RMS範囲が不正です");
  let sum=0;
  for(const c of channels)for(let i=start;i<end;i++)sum+=c[i]*c[i];
  const result=Math.sqrt(sum/((end-start)*channels.length));
  if(!Number.isFinite(result))throw RangeError("RMS値が不正です");
  return result;
}
export function rmsCorrection(reference,local){
  if(!Number.isFinite(reference)||reference<0||!Number.isFinite(local)||local<0)
    throw RangeError("音量補正係数が不正です");
  return reference===0||local===0?1:Math.min(MAX_CALIBRATION_GAIN,reference/local);
}
export function createLocalRMSCalibration(channels,windowFrames){
  const reference=pcmRMS(channels),length=channels[0].length;
  if(!Number.isSafeInteger(windowFrames)||windowFrames<1)throw RangeError("RMS窓長が不正です");
  const width=Math.min(length,windowFrames);
  return Object.freeze({reference,windowFrames:width,scaleAt(frame,mode="natural"){
    validateCalibration(mode);
    if(!Number.isFinite(frame))throw RangeError("RMS参照位置が不正です");
    if(mode==="natural")return 1;
    const center=Math.min(length-1,Math.max(0,Math.round(frame)));
    const start=Math.min(length-width,Math.max(0,center-Math.floor(width/2)));
    return rmsCorrection(reference,pcmRMS(channels,start,start+width));
  }});
}

// Compare a bounded set of matching Source/Wet windows. Readers stay in charge
// of their own cache and only one window pair is resident at a time.
export async function measureProgressiveRMSCorrection(referenceReader,wetReader,
  {windowFrames=48_000,windowCount=5,centerFrame,wetFrameOffset=0,priority="playback"}={}){
  for(const [reader,label] of [[referenceReader,"Source"],[wetReader,"Wet"]]){
    if(!reader||typeof reader.read!=="function"||!Number.isSafeInteger(reader.sourceFrames)||
       reader.sourceFrames<1||![1,2].includes(reader.channelCount)||
       !Number.isFinite(reader.sampleRate)||reader.sampleRate<=0)
      throw new TypeError(`${label}の逐次readerが不正です`);
  }
  if(referenceReader.sampleRate!==wetReader.sampleRate||
     !Number.isSafeInteger(windowFrames)||windowFrames<1||
     !Number.isSafeInteger(windowCount)||windowCount<1||windowCount>16||
     (centerFrame!==undefined&&!Number.isFinite(centerFrame))||
     !Number.isSafeInteger(wetFrameOffset)||wetFrameOffset<0||
     !["background","playback","scrub"].includes(priority))
    throw new RangeError("逐次RMS補正の計測条件が不正です");
  const span=Math.min(referenceReader.sourceFrames,wetReader.sourceFrames-wetFrameOffset);
  if(span<1)return Object.freeze({scale:1,referenceRMS:0,wetRMS:0,referencePeak:0,wetPeak:0,
    windowFrames:0,windowStarts:Object.freeze([]),sampleCount:0,noOverlap:true});
  const frames=Math.min(windowFrames,span);
  const last=span-frames;
  const selectedStart=centerFrame===undefined?null:Math.max(0,Math.min(last,
    Math.round(centerFrame)-Math.floor(frames/2)));
  const starts=selectedStart===null?[...new Set(Array.from({length:windowCount},(_,i)=>
    windowCount===1?Math.floor(last/2):Math.round(last*i/(windowCount-1))))]:[selectedStart];
  let referenceEnergy=0,wetEnergy=0,sampleCount=0,wetPeak=0,referencePeak=0;
  for(const startFrame of starts){
    const reference=await referenceReader.read(startFrame,frames,{priority});
    const wetStartFrame=startFrame+wetFrameOffset;
    const wet=await wetReader.read(wetStartFrame,frames,{priority});
    for(const [block,reader,label,expectedStart] of [[reference,referenceReader,"Source",startFrame],
      [wet,wetReader,"Wet",wetStartFrame]])
      if(block?.startFrame!==expectedStart||block.channels?.length!==reader.channelCount||
         !block.channels.every(channel=>channel instanceof Float32Array&&channel.length===frames))
        throw Error(`${label}逐次RMS readerが要求範囲を返しませんでした`);
    const channels=Math.max(reference.channels.length,wet.channels.length);
    for(let channel=0;channel<channels;channel++){
      const source=reference.channels[Math.min(channel,reference.channels.length-1)];
      const output=wet.channels[Math.min(channel,wet.channels.length-1)];
      for(let frame=0;frame<frames;frame++){
        const a=source[frame],b=output[frame];
        if(!Number.isFinite(a)||!Number.isFinite(b))throw RangeError("逐次RMS計測に無効なPCMがあります");
        referenceEnergy+=a*a;wetEnergy+=b*b;
        referencePeak=Math.max(referencePeak,Math.abs(a));wetPeak=Math.max(wetPeak,Math.abs(b));
      }
      sampleCount+=frames;
    }
  }
  const referenceRMS=Math.sqrt(referenceEnergy/sampleCount),wetRMS=Math.sqrt(wetEnergy/sampleCount);
  return Object.freeze({scale:rmsCorrection(referenceRMS,wetRMS),referenceRMS,wetRMS,
    referencePeak,wetPeak,windowFrames:frames,windowStarts:Object.freeze(starts),sampleCount});
}
