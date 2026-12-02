import {reconcileLoopEndpoint} from "../shared/atf/player-ab-markers.mjs";

// Adapter only: ATF owns endpoint-crossing semantics. The selected end wins
// and an interval retains its former length when the other end is crossed.
export function editAxisRange(current,edge,frame,length){
  if(!Number.isSafeInteger(length)||length<1||!Number.isFinite(frame)||!["a","b"].includes(edge))
    throw new RangeError("反復範囲の端点が不正です");
  const bounds=reconcileLoopEndpoint({a:current.rangeStartFrame,b:current.rangeEndFrame},edge,Math.round(frame),length);
  if(!bounds)throw new RangeError("反復範囲が不正です");
  return {rangeStartFrame:bounds.a,rangeEndFrame:bounds.b};
}
