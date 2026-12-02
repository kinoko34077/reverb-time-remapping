import {validatePCM} from "./convolution.mjs";

// A single module load per context, including concurrent callers. Failures
// are not cached. The caller owns node lifetime, transport and safety.
const modules=new WeakMap();
export async function createIntegratedStreamNode(ctx,ir,{inputChannels=1,maxEvents,sparseSource=null,...options}={}){
  const h=validatePCM(ir);
  if(h.origin!==0||h.sampleRate!==ctx.sampleRate||![1,2].includes(inputChannels)||
     !Number.isSafeInteger(maxEvents)||maxEvents<1)
    throw RangeError("invalid T3 worklet configuration");
  if(!ctx.audioWorklet||typeof globalThis.AudioWorkletNode!=="function")throw Error("T3 AudioWorklet unavailable");
  let loaded=modules.get(ctx);
  if(!loaded){
    loaded=ctx.audioWorklet.addModule(new URL("./integrated-stream.worklet.mjs",import.meta.url));
    modules.set(ctx,loaded);loaded.catch(()=>{if(modules.get(ctx)===loaded)modules.delete(ctx);});
  }
  await loaded;
  return new AudioWorkletNode(ctx,"rtr-integrated-stream",{
    numberOfInputs:sparseSource?0:1,numberOfOutputs:sparseSource?2:1,channelCount:inputChannels,
    channelCountMode:"explicit",channelInterpretation:"discrete",
    outputChannelCount:Array(sparseSource?2:1).fill(Math.max(inputChannels,h.channels.length)),
    processorOptions:{...options,ir:h,inputChannels,maxEvents,sparseSource}
  });
}
