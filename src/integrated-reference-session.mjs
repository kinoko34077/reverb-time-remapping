import {validatePCM,checkPCMBudget,DEFAULT_PCM_BUDGET_BYTES,alignPCM,mixAligned} from "./convolution.mjs";
import {validatePlaybackSpeed} from "../shared/atf/source-timeline.mjs";
import {renderIntegratedContinuous} from "./integrated-continuous.mjs";
import {createComparisonTimeline} from "./comparison-timeline.mjs";
import {PREVIEW_LEVEL} from "./output-protection.mjs";

// A finite, explicitly scheduled T3 experiment. Output coordinates are
// local to [min(0,delay), min(0,delay)+outputFrames). Excitation ends at
// excitationFrames in SOURCE coordinates, independently of the output.
// This schedule is not a recording or a claim of interactive T3 operation.
export function validateContributionSchedule(value,{sourceFrames,sampleRate,delay=0}={}){
  const p=value??{};
  const {outputFrames,holdStart,holdEnd,excitationFrames,resumeRate=1}=p;
  if(!Number.isFinite(sampleRate)||sampleRate<=0||p.sampleRate!==sampleRate||
     ![sourceFrames,outputFrames,holdStart,holdEnd,excitationFrames,delay].every(Number.isSafeInteger)||
     sourceFrames<1||outputFrames<1||holdStart<0||holdStart>=holdEnd||holdEnd>outputFrames||
     excitationFrames<1||excitationFrames>sourceFrames)
    throw RangeError("invalid finite contribution schedule");
  const start=Math.min(0,delay),end=start+outputFrames;
  if(!Number.isSafeInteger(end)||!Number.isSafeInteger(delay+excitationFrames)||
     end<Math.max(excitationFrames,delay+excitationFrames))
    throw RangeError("output interval must cover explicitly selected excitation");
  return Object.freeze({sampleRate,outputFrames,holdStart,holdEnd,excitationFrames,
    resumeRate:validatePlaybackSpeed(resumeRate)});
}
function inputFor(x,schedule){
  return {origin:0,sampleRate:x.sampleRate,channels:x.channels.map(c=>c.subarray(0,schedule.excitationFrames))};
}
export function renderContributionSchedule(input,ir,value,{delay=0,maxBytes=DEFAULT_PCM_BUDGET_BYTES}={}){
  const x=validatePCM(input),h=validatePCM(ir);
  if(x.origin!==0||x.sampleRate!==h.sampleRate||h.origin!==0)throw RangeError("invalid finite contribution material");
  const p=validateContributionSchedule(value,{sourceFrames:x.length,sampleRate:x.sampleRate,delay});
  // The schedule itself is bounded before allocating its explicit history.
  checkPCMBudget(8*p.outputFrames+4*(x.length*x.channels.length+h.length*h.channels.length),maxBytes);
  const start=Math.min(0,delay),clock=Float64Array.from({length:p.outputFrames},(_,i)=>
    i<p.holdStart?i:i<p.holdEnd?p.holdStart:p.holdStart+(i-p.holdEnd)*p.resumeRate);
  return renderIntegratedContinuous(inputFor(x,p),ir,clock,{clockOrigin:start,delay,maxBytes});
}
export function createContributionReferenceSession(input,ir,value,wet,{delay=0,maxBytes=DEFAULT_PCM_BUDGET_BYTES}={}){
  const x=validatePCM(input),h=validatePCM(ir),y=validatePCM(wet);
  const p=validateContributionSchedule(value,{sourceFrames:x.length,sampleRate:x.sampleRate,delay});
  const start=Math.min(0,delay),end=start+p.outputFrames;
  if(x.origin!==0||h.origin!==0||x.sampleRate!==h.sampleRate||y.origin!==start||
     y.sampleRate!==x.sampleRate||y.length!==p.outputFrames||
     y.channels.length!==Math.max(x.channels.length,h.channels.length)||!wet.history||!wet.stats)
    throw Error("invalid contribution result coordinates");
  // Retained output + aligned Dry + one selected Mix + bounded source and IR.
  checkPCMBudget(4*(x.length*x.channels.length+h.length*h.channels.length+3*y.length*y.channels.length),maxBytes);
  const dry=alignPCM(inputFor(x,p),{start,end,channelCount:y.channels.length,maxBytes});
  const timeline=createComparisonTimeline({interval:{start,end},sampleRate:x.sampleRate});
  const signals={dry,"integrated-reference":wet};
  return Object.freeze({timeline,signals,gain:PREVIEW_LEVEL,irWindow:{startFrame:0,endFrame:h.length},
    contribution:{schedule:p,algorithm:wet.algorithm,history:{...wet.history},stats:{...wet.stats}},
    select(mode,mix,solo,{normalCalibration="natural"}={}){
      if(mode!=="integrated-reference"||!["mix","dry","wet"].includes(solo)||
         !Number.isFinite(mix)||mix<0||mix>1||normalCalibration!=="natural")
        throw RangeError("finite contribution reference supports natural Mix only");
      return solo==="dry"?dry:solo==="wet"?wet:mixAligned(dry,wet,mix,{maxBytes});
    }});
}
