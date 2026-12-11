import {renderConvolution,validatePCM} from "./convolution.mjs";

const integer=(value,name)=>{
  if(!Number.isSafeInteger(value))throw new RangeError(`${name} must be a safe integer`);
  return value;
};

function finiteClock(clock){
  if(!(clock instanceof Float64Array)&&!Array.isArray(clock))
    throw new TypeError("finite Integrated clock history required");
  if(!clock.length)throw new RangeError("finite Integrated clock history required");
  for(let i=0;i<clock.length;i++)if(!Number.isFinite(clock[i]))
    throw new RangeError("finite Integrated clock history required");
}

function normalizeSegments(segments,clock,clockOrigin){
  if(!Array.isArray(segments)||!segments.length)
    throw new RangeError("piecewise clock segments required");
  let next=clockOrigin;
  return segments.map((segment,index)=>{
    const start=integer(segment?.start,"segment start"),end=integer(segment?.end,"segment end"),
      speed=segment?.speed;
    if(start!==next||end<=start||!Number.isFinite(speed))
      throw new RangeError("clock segments must be contiguous, nonempty and have finite speed");
    const anchor=clock[start-clockOrigin];
    if(!Number.isFinite(anchor))throw new RangeError("segment begins outside clock history");
    // The UI clock is accumulated from a constant speed within each segment.
    // Compare against the same recurrence: a relative tolerance based directly
    // on a large absolute clock offset can otherwise admit whole-frame jumps.
    let expected=anchor;
    for(let frame=start;frame<end;frame++){
      const actual=clock[frame-clockOrigin];
      const tolerance=4*Number.EPSILON*Math.max(1,Math.abs(expected),Math.abs(actual));
      if(!Number.isFinite(actual)||!Number.isFinite(expected)||Math.abs(actual-expected)>tolerance)
        throw new RangeError(`clock segment ${index} is not affine at frame ${frame}`);
      expected+=speed;
    }
    next=end;
    return {start,end,speed,anchor};
  }).map((segment,index)=>{
    if(index+1<segments.length){
      const nextSegment=segments[index+1];
      if(nextSegment.start!==segment.end)throw new RangeError("clock segments have a gap or overlap");
    }
    return segment;
  });
}

const framePhase=value=>{
  const stable=Math.round(value*1e12)/1e12;
  const integer=Math.floor(stable);
  return {integer,phase:stable-integer};
};

function readZeroRange(ir,age,lo,hi){
  if(age<lo||age>=hi)return 0;
  const index=Math.floor(age),fraction=age-index;
  const left=ir[index]??0;
  if(fraction===0)return left;
  const right=index+1<hi?(ir[index+1]??0):0;
  return left+(right-left)*fraction;
}

function sliceKernel(ir,range){
  const {lo=0,hi=ir.length,boundary="zero"}=range??{};
  if(!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||lo<0||lo>=hi||hi>ir.length||boundary!=="zero")
    throw new RangeError("Integrated segment history currently requires a valid zero-boundary IR range");
  return {lo,hi,boundary,channels:ir.channels.map(channel=>channel.subarray(lo,hi))};
}

async function buildHistorySegment(input,ir,segment,{clock,clockOrigin,placement,range,convolve}){
  const first=Math.max(segment.start,placement),last=Math.min(segment.end,placement+input.length);
  if(last<=first)return [];
  const groups=new Map();
  for(let frame=first;frame<last;frame++){
    const sourceIndex=frame-placement;
    let active=false;
    for(const channel of input.channels)if(channel[sourceIndex]!==0){active=true;break;}
    if(!active)continue;
    const shifted=clock[frame-clockOrigin]+range.lo;
    const {integer:anchor,phase}=framePhase(shifted);
    let group=groups.get(phase);
    if(!group){group={min:anchor,max:anchor,values:new Map()};groups.set(phase,group);}
    group.min=Math.min(group.min,anchor);group.max=Math.max(group.max,anchor);
    let values=group.values.get(anchor);
    if(!values){values=new Float64Array(input.channels.length);group.values.set(anchor,values);}
    for(let channel=0;channel<input.channels.length;channel++)
      values[channel]+=input.channels[channel][sourceIndex];
  }
  const maps=[];
  for(const [phase,group] of groups){
    const length=group.max-group.min+1;
    const channels=Array.from({length:input.channels.length},()=>new Float32Array(length));
    for(const [anchor,values] of group.values){
      const index=anchor-group.min;
      for(let channel=0;channel<channels.length;channel++)channels[channel][index]=values[channel];
    }
    const source={origin:group.min,sampleRate:input.sampleRate,channels};
    const kernel={origin:0,sampleRate:input.sampleRate,
      channels:range.channels.map(channel=>Float32Array.from(channel))};
    const response=await convolve(source,kernel);
    maps.push({phase,origin:response.origin,channels:response.channels,inputOrigin:group.min,inputChannels:channels});
  }
  return maps;
}

function sampleMap(map,frame,channel){
  const index=frame-map.origin;
  return index>=0&&index<map.channels[channel].length?map.channels[channel][index]:0;
}

function inputAt(group,frame,channel){
  const index=frame-group.inputOrigin;
  const samples=group.inputChannels[group.inputChannels.length===1?0:channel];
  return samples&&index>=0&&index<samples.length?samples[index]:0;
}

function addHistoryAt(sums,maps,clockValue,range,irChannels){
  const {integer,phase}=framePhase(clockValue);
  for(const map of maps){
    const delta=phase-map.phase;
    for(let channel=0;channel<sums.length;channel++){
      if(delta>=0){
        const left=sampleMap(map,integer,channel);
        const right=sampleMap(map,integer+1,channel)-inputAt(map,integer+1,channel)*irChannels[irChannels.length===1?0:channel][range.lo];
        sums[channel]+=(1-delta)*left+delta*right;
      }else{
        const t=delta+1;
        const left=sampleMap(map,integer-1,channel);
        const right=sampleMap(map,integer,channel);
        const causalRight=right-inputAt(map,integer,channel)*irChannels[irChannels.length===1?0:channel][range.lo];
        sums[channel]+=(1-t)*left+t*causalRight;
      }
    }
  }
}

// Finite exact-raw reference path for a piecewise-constant Integrated clock.
// Completed clock segments are transformed into reusable anchor-domain
// convolution maps. The current segment remains causal in output time.
// This is a contract/algorithm slice; long-source progressive integration and
// repeat/pingpong boundaries are separate work.
export async function renderIntegratedSegmentsRaw(input,ir,clock,{segments,
  clockOrigin=0,range={lo:0,hi:ir?.channels?.[0]?.length,boundary:"zero"},
  convolve=renderConvolution}={}){
  const x=validatePCM(input),h=validatePCM(ir);
  if(x.sampleRate!==h.sampleRate||h.origin!==0)
    throw new RangeError("Integrated source and IR must share the processing rate");
  finiteClock(clock);integer(clockOrigin,"clock origin");
  const clockEnd=integer(clockOrigin+clock.length,"clock end"),placement=integer(x.origin,"first placement");
  if(placement<clockOrigin||placement+x.length>clockEnd)
    throw new RangeError("Integrated input placements require finite clock history");
  const normalized=normalizeSegments(segments,clock,clockOrigin);
  if(normalized[0].start!==clockOrigin||normalized.at(-1).end!==clockEnd)
    throw new RangeError("clock segments must cover the supplied clock history");
  const selectedRange=sliceKernel(h,range),nChannels=Math.max(x.channels.length,h.channels.length);
  const output=Array.from({length:nChannels},()=>new Float32Array(clock.length));
  const completed=[];
  for(const segment of normalized){
    const currentStart=Math.max(segment.start,placement),currentEnd=Math.min(segment.end,placement+x.length);
    let current=null;
    if(currentEnd>currentStart){
      const sourceChannels=x.channels.map(channel=>channel.subarray(currentStart-placement,currentEnd-placement));
      const source={origin:currentStart,sampleRate:x.sampleRate,channels:sourceChannels};
      const lags=Math.max(1,segment.end-currentStart);
      const effective=Array.from({length:h.channels.length},(_,channel)=>{
        const irChannel=h.channels[h.channels.length===1?0:channel];
        return Float32Array.from({length:lags},(_,lag)=>readZeroRange(irChannel,segment.speed*lag,selectedRange.lo,selectedRange.hi));
      });
      current=await convolve(source,{origin:0,sampleRate:h.sampleRate,channels:effective});
    }
    const sums=new Float64Array(nChannels);
    for(let frame=segment.start;frame<segment.end;frame++){
      sums.fill(0);
      const now=clock[frame-clockOrigin];
      for(const maps of completed)addHistoryAt(sums,maps,now,selectedRange,h.channels);
      if(current&&frame>=currentStart){
        const index=frame-current.origin;
        for(let channel=0;channel<nChannels;channel++)
          sums[channel]+=current.channels[channel][index]??0;
      }
      for(let channel=0;channel<nChannels;channel++){
        const value=Math.fround(sums[channel]);
        if(!Number.isFinite(value))throw new RangeError("nonfinite Integrated output");
        output[channel][frame-clockOrigin]=value;
      }
    }
    completed.push(await buildHistorySegment(x,h,segment,{clock,clockOrigin,placement,
      range:selectedRange,convolve}));
  }
  return {origin:clockOrigin,sampleRate:x.sampleRate,channels:output,
    stats:{clockSegments:normalized.length,phaseGroups:completed.reduce((n,maps)=>n+maps.length,0),
      completedSegments:completed.length}};
}
