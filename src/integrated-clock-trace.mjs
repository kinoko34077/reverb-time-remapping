// Compact, piecewise clock for Integrated Remapping.
// Each segment stores the exact finite decimal input rate, not one Float64
// clock value per output frame. This keeps clock history proportional to the
// number of user changes and makes hard IR boundaries independent of binary
// accumulation drift.

const gcd=(a,b)=>{a=a<0n?-a:a;b=b<0n?-b:b;while(b){const r=a%b;a=b;b=r;}return a||1n;};
function rational(n,d=1n){
  if(d<0n){n=-n;d=-d;}
  const divisor=gcd(n,d);
  return {n:n/divisor,d:d/divisor};
}
function add(a,b){return rational(a.n*b.d+b.n*a.d,a.d*b.d);}
function subtract(a,b){return rational(a.n*b.d-b.n*a.d,a.d*b.d);}
function multiplyInteger(a,n){return rational(a.n*BigInt(n),a.d);}
function decimal(value,label){
  const number=Number(value);
  if(!Number.isFinite(number))throw new RangeError(`${label} must be finite`);
  // Use Number's shortest round-trip decimal. UI parameters are Numbers today;
  // accepting an unbounded raw string here could allocate enormous BigInts.
  const text=number.toString();
  const [mantissa,exponentText="0"]=text.toLowerCase().split("e");
  const exponent=Number(exponentText),negative=mantissa.startsWith("-");
  const unsigned=mantissa.replace(/^[+-]/,"");
  const [whole="0",fraction=""]=unsigned.split(".");
  let n=BigInt((whole||"0")+fraction),scale=fraction.length-exponent;
  if(negative)n=-n;
  if(scale<0){n*=10n**BigInt(-scale);scale=0;}
  return rational(n,10n**BigInt(scale));
}
function safeFrame(value,label){
  if(!Number.isSafeInteger(value))throw new RangeError(`${label} must be a safe integer`);
  return value;
}

export function createIntegratedClockTrace(segments,{origin=0,initial="0"}={}){
  safeFrame(origin,"origin");
  if(!Array.isArray(segments)||segments.length===0)throw new RangeError("clock segments required");
  const base=decimal(initial,"initial clock");
  let next=origin;
  let prefix=base,previous=null;
  const normalized=segments.map((item,index)=>{
    const start=safeFrame(item?.start,"segment start"),end=safeFrame(item?.end,"segment end");
    if(start!==next||end<=start)throw new RangeError("clock segments must be contiguous and nonempty");
    const speed=decimal(item.speed,"speed"),seek=index===0?rational(0n):decimal(item.seek??"0","seek");
    if(previous)prefix=add(add(prefix,multiplyInteger(previous.speed,previous.end-previous.start)),seek);
    next=end;
    const segment=Object.freeze({start,end,speed,seek,prefix});
    previous=segment;
    return segment;
  });
  const end=next;
  function at(frame){
    safeFrame(frame,"clock frame");
    if(frame<origin||frame>end)throw new RangeError("clock frame outside trace");
    let low=0,high=normalized.length-1;
    while(low<high){
      const middle=Math.ceil((low+high)/2);
      if(normalized[middle].start<=frame)low=middle;else high=middle-1;
    }
    const segment=normalized[low];
    return add(segment.prefix,multiplyInteger(segment.speed,frame-segment.start));
  }
  return Object.freeze({origin,end,segmentCount:normalized.length,clockSamples:0,
    at(frame){const value=at(frame),result=Number(value.n)/Number(value.d);
      if(!Number.isFinite(result))throw new RangeError("Integrated clock is not finite");
      return result;
    },
    ageAt(frame,anchor){
      safeFrame(anchor,"anchor frame");
      if(anchor<origin||anchor>end)throw new RangeError("anchor outside trace");
      const age=subtract(at(frame),at(anchor));
      const result=Number(age.n)/Number(age.d);
      if(!Number.isFinite(result))throw new RangeError("Integrated age is not finite");
      return result;
    }
  });
}
