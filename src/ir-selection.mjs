import {editAxisRange} from "./axis-range.mjs";

// Shared ATF gestures are reused for extraction and spectral repetition.
// This adapter owns only RTR's spectral age coordinates.
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const frame=(value,fallback)=>Number.isFinite(value)?Math.round(value):fallback;

export function spectralSelection({frames,start,end,reference,looping}){
  if(!Number.isSafeInteger(frames)||frames<1)
    return {frames:0,start:0,end:0,reference:0,looping:!!looping};
  const a=clamp(frame(start,0),0,frames-1);
  const b=clamp(frame(end,frames),a+1,frames);
  const ref=clamp(frame(reference,a),looping?a:0,looping?b-1:frames-1);
  return {frames,start:a,end:b,reference:ref,looping:!!looping};
}
export function editSpectralSelection(selection,{edge,frame:position,delta=0}={}){
  const {frames,looping}=selection;
  if(!frames)return selection;
  let {start,end,reference}=selection;
  if(edge==="a")start=clamp(frame(position,start),0,end-1);
  else if(edge==="b")end=clamp(frame(position,end),start+1,frames);
  else{
    const width=end-start;
    const nextStart=clamp(start+frame(delta,0),0,frames-width);
    reference+=nextStart-start;start=nextStart;end=start+width;
  }
  return spectralSelection({frames,start,end,reference,looping});
}

// B: a single material-local half-open selection, regardless of the IR
// processing strategy. Reference is independent except for active repetition.
export function editSharedIRSelection(selection,{edge,frame,delta=0}={}){
  if(!selection.frames||!edge)return editSpectralSelection(selection,{delta});
  const bounds=editAxisRange({rangeStartFrame:selection.start,rangeEndFrame:selection.end},
    edge,frame,selection.frames);
  return spectralSelection({...selection,start:bounds.rangeStartFrame,end:bounds.rangeEndFrame});
}
