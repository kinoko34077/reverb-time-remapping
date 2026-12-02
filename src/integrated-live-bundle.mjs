import {createComparisonTimeline} from "./comparison-timeline.mjs";
import {createPreviewPlayer} from "./preview-player.mjs";
import {encodeSparseSource,createIntegratedLiveBridge} from "./integrated-live-bridge.mjs";
import {PREVIEW_LEVEL} from "./output-protection.mjs";

export function createIntegratedLiveBundle(ctx,{sourcePCM,kernel,processingIR,settings,bus}){
  const sparseSource=encodeSparseSource(sourcePCM),n=sparseSource.frames,sr=sourcePCM.sampleRate;
  const timeline=createComparisonTimeline({interval:{start:0,end:n},sampleRate:sr});
  const meta=(pcm,domain)=>({domain,origin:0,frames:pcm.channels[0].length,sampleRate:pcm.sampleRate,channels:pcm.channels.length});
  const series={source:{pcm:sourcePCM,domain:"source",origin:0},ir:{pcm:processingIR,domain:"ir",origin:0},
    dry:{pcm:sourcePCM,domain:"comparison",origin:0,basis:"material-reference"}};
  let disposed=false;
  return {timeline,source:meta(sourcePCM,"source"),ir:meta(processingIR,"ir"),series,sourcePCM,kernel,settings,
    mode:"integrated-live",integratedLive:true,progressive:false,liveMix:true,independentWet:false,
    irRange:{axis:"ir",start:0,end:processingIR.channels[0].length,sampleRate:sr},
    async createRoute(mix,onState){
      if(disposed)throw Error("session disposed");
      if(mix.calibration!=="natural")throw Error("T3 uses natural Mix");
      const player=createPreviewPlayer(ctx,{onState,outputDestination:bus,createBridge:options=>
        createIntegratedLiveBridge(ctx,processingIR,sparseSource,{mix:mix.wet,solo:mix.bypass?"dry":mix.solo,onEvent:options.onEvent})});
      try{
        player.setVolume(mix.gain);
        if(!await player.load(sourcePCM,PREVIEW_LEVEL.applied,{frame:0,resume:false,reset:true}))throw Error("T3 route rejected");
        return player;
      }catch(error){player.dispose();throw error;}
    },
    dispose(){disposed=true;}
  };
}
