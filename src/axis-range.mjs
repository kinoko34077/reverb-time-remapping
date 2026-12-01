// RTR transport ranges are half-open and use the actual axis frame domain.
// Preserve the dragged endpoint when it crosses its peer; move that peer
// only as far as required. Used by both Source and Wet editor adapters.
export function editAxisRange(current,edge,frame,length){
  if(!Number.isSafeInteger(length)||length<1||!Number.isFinite(frame)||!["a","b"].includes(edge))
    throw new RangeError("反復範囲の端点が不正です");
  const at=Math.min(length,Math.max(0,Math.round(frame)));
  const start=edge==="a"?Math.min(at,length-1):Math.max(0,Math.min(current.rangeStartFrame,at-1));
  const end=edge==="b"?Math.max(1,at):Math.min(length,Math.max(current.rangeEndFrame,start+1));
  return {rangeStartFrame:start,rangeEndFrame:end};
}
