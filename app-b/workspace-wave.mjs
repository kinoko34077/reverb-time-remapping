import {createPlayerWaveEditor} from "../shared/atf/player-wave-editor.mjs";
import {buildWaveformOverview,drawOverviewPeaks} from "../shared/atf/waveform-range-peaks.mjs";

// Thin presentation adapter. The API supplies bounded PCM; the shared
// ATF editor and overview own waveform sampling, drawing and gesture geometry.
export function createWorkspaceWave({root,engine,series,detail=false,getRange=()=>null,onRangeDraft=()=>{},onRangeMoveDraft=()=>{},onRangeCommit=()=>{},onRangeCancel=()=>{},onSeek=()=>{},getFrame=()=>0,getViewOnly=()=>false,canSeek=()=>true,canLiveScrub=()=>false,onLiveScrub=()=>{}}){
  const canvas=root.querySelector("[data-overview]"),position=root.querySelector("[data-position]"),
    range=root.querySelector("[data-range]"),moveHandle=root.querySelector("[data-range-move]"),
    overviewAction=root.querySelector("[data-build-overview]"),overviewStatus=root.querySelector("[data-overview-status]"),overviewActions=root.querySelector("[data-overview-actions]");
  let reader=null,metadata=null,revision=-1,work=null,disposed=false,center=0,editor=null,dragRange=null,moveGesture=null,deferred=false,seriesName=null;
  let detailCanvas=null,detailPosition=null,overviewViewport=null,spanObserver=null;
  let lastDetailProjection=null;
  const pointers=new Set();
  // Position navigation and range editing have independent capabilities.
  const positionViewOnly=()=>getViewOnly()||!canSeek();
  const appliedFrame=()=>metadata?Math.max(0,Math.min(metadata.frames,Number(getFrame())||0)):0;
  const navigationKey=e=>!e.ctrlKey&&!e.metaKey&&!e.altKey&&["ArrowLeft","ArrowRight","Home","End"].includes(e.key);
  function paintDetailPosition(){
    if(!detailPosition||!editor||!metadata)return;
    const frame=appliedFrame(),span=editor.spanFrames,width=detailCanvas.clientWidth,viewOnly=positionViewOnly();
    // The shared editor owns signal rendering. Only project changed overlay
    // geometry; paused RAF and repeated callbacks need no DOM writes.
    const key=[revision,frame,center,span,width,viewOnly].join(":");
    if(key===lastDetailProjection)return;
    lastDetailProjection=key;
    const fraction=.5+(frame-center)/span;
    detailPosition.dataset.frame=String(frame);
    detailPosition.hidden=!width||fraction<0||fraction>1;
    detailPosition.style.left=100*fraction+"%";
    // The pinned shared editor exposes its actual span; project that
    // existing geometry without installing a second viewport state.
    const a=Math.max(0,center-span/2),b=Math.min(metadata.frames,center+span/2);
    overviewViewport.style.left=100*a/metadata.frames+"%";
    overviewViewport.style.width=100*Math.max(0,b-a)/metadata.frames+"%";
    overviewViewport.hidden=!width;
    if(!viewOnly){
      detailCanvas.setAttribute("aria-valuenow",String(Math.min(metadata.frames-1,Math.round(frame))));
      detailCanvas.setAttribute("aria-valuetext",((frame+(metadata.origin??0))/metadata.sampleRate).toFixed(3)+" s");
    }
  }
  function refreshDetail(force=false){editor?.refresh(force);paintDetailPosition();}
  const setOverviewStatus=text=>{if(overviewStatus)overviewStatus.textContent=text;};
  const paint=(redraw=false)=>{
    if(!reader||disposed||!canvas.clientWidth)return;
    if(redraw)drawOverviewPeaks(canvas,reader.overviewPeaks,{source:reader,cssHeight:canvas.clientHeight,minWidth:1});
    const n=reader.sourceFrames;
    if(redraw)canvas.dataset.ready=String(reader.overviewPeaks?.filter(Boolean).length??0);
    position.style.left=100*Math.max(0,Math.min(n,getFrame()))/n+"%";
    canvas.setAttribute("aria-valuemax",String(n-1));
    const cursor=detail&&positionViewOnly()?center:appliedFrame();
    canvas.setAttribute("aria-valuenow",String(Math.min(n-1,Math.max(0,Math.round(cursor)))));
    canvas.setAttribute("aria-valuetext",((cursor+(metadata.origin??0))/metadata.sampleRate).toFixed(3)+" s");
    paintDetailPosition();
    const r=getRange();range.hidden=!r;
    if(r){range.style.left=100*r.start/n+"%";range.style.width=100*(r.end-r.start)/n+"%";}
    if(moveHandle){
      moveHandle.hidden=!r||r.end-r.start>=n||getViewOnly();
      if(r){
        moveHandle.style.left=100*(r.start+r.end)/2/n+"%";
        moveHandle.setAttribute("aria-valuemin","0");
        moveHandle.setAttribute("aria-valuemax",String(n-r.end+r.start));
        moveHandle.setAttribute("aria-valuenow",String(r.start));
        moveHandle.setAttribute("aria-valuetext",(r.start/metadata.sampleRate).toFixed(3)+" s");
      }
    }
  };
  const seekReference=frame=>{if(!positionViewOnly())onSeek({domain:metadata.domain,frame,sampleRate:metadata.sampleRate});};
  let liveGesture=null,liveHandled=false,gestureCounter=0;
  function cancelLive(){if(liveGesture){const g=liveGesture;liveGesture=null;onLiveScrub({...g,phase:"cancel",speed:0});}}
  if(detail){
    let multi=false,referenceDraft=null,gestureRevision=-1,rangeAtStart=null;
    detailCanvas=root.querySelector("[data-detail]");const wrap=detailCanvas.parentElement,doc=root.ownerDocument;
    overviewViewport=doc.createElement("i");overviewViewport.dataset.overviewViewport="";overviewViewport.hidden=true;overviewViewport.setAttribute("aria-hidden","true");canvas.parentElement.insertBefore(overviewViewport,position);
    detailPosition=doc.createElement("i");detailPosition.dataset.detailPosition="";detailPosition.hidden=true;detailPosition.setAttribute("aria-hidden","true");wrap.append(detailPosition);
    editor=createPlayerWaveEditor({canvas:detailCanvas,wrap,overviewSelection:range,continuousRefresh:true,
      markerA:root.querySelector("[data-edge-a]"),markerB:root.querySelector("[data-edge-b]"),
      zoomIn:root.querySelector("[data-zoom-in]"),zoomOut:root.querySelector("[data-zoom-out]"),
      zoomLabel:root.querySelector("[data-zoom-label]"),rulerTicks:[...root.querySelectorAll("[data-ruler-tick]")],
      getPosition:()=>metadata?center/metadata.sampleRate:0,
      // Wheel/zoom/pinch relocate the viewport only. The finite IR
      // reference is committed once per deliberate single-pointer gesture.
      onPosition:seconds=>{
        center=Math.round(seconds*(metadata?.sampleRate??48000));
        if(metadata&&gestureRevision===revision&&pointers.size===1&&!multi&&!positionViewOnly()&&wrap.dataset.interaction==="pan")
          referenceDraft=Math.min(metadata.frames-1,Math.max(0,center));
        refreshDetail();
      },
      onStart:()=>{},onScrubMotion:(speed,phase,frame)=>{
        if(phase==="cancel"){cancelLive();return;}
        if(phase==="release"){
          if(liveGesture){const g=liveGesture;liveGesture=null;onLiveScrub({...g,speed,phase});}
          return;
        }
        if(!metadata||gestureRevision!==revision||pointers.size!==1||multi||positionViewOnly()||!canLiveScrub()){
          cancelLive();return;
        }
        // No playback change on an initial tap or stationary pinch.
        if(!liveGesture&&phase!=="move")return;
        if(!Number.isSafeInteger(frame))return;
        if(!liveGesture){liveHandled=true;liveGesture={gesture:++gestureCounter,sampleRate:metadata.sampleRate,seriesRevision:revision,frame};}
        liveGesture.frame=Math.max(0,Math.min(metadata.frames-1,frame));
        onLiveScrub({...liveGesture,speed,phase});
      },onScrubState:()=>{},
      onAB:(edge,frame)=>{
        const current=dragRange??getRange();
        if(edge&&current&&metadata&&gestureRevision===revision&&!multi&&!getViewOnly()){
          dragRange=onRangeDraft(edge,frame,rangeAtStart??current);return {a:dragRange.start,b:dragRange.end,enabled:true};
        }
        return current?{a:current.start,b:current.end,enabled:!getViewOnly()}:{a:-(metadata?.frames??1),b:2*(metadata?.frames??1),enabled:false};
      }});
    // ATF owns the keyboard geometry. In normal operation its movement is
    // a seek; explicit view-only mode keeps the exact same key visual-only.
    detailCanvas.addEventListener("keydown",e=>{
      if(metadata&&navigationKey(e)&&!positionViewOnly()&&!pointers.size)center=Math.min(metadata.frames-1,Math.round(appliedFrame()));
    },true);
    detailCanvas.addEventListener("keydown",e=>{
      if(metadata&&navigationKey(e)&&!positionViewOnly()&&!pointers.size)seekReference(Math.min(metadata.frames-1,Math.max(0,center)));
      paintDetailPosition();
    });
    // The shared editor already owns wheel geometry. Plain scroll moves time;
    // Ctrl/Command+wheel is visual zoom, never a seek.
    detailCanvas.addEventListener("wheel",e=>{
      if(metadata&&!positionViewOnly()&&!e.ctrlKey&&!e.metaKey&&!pointers.size)center=Math.min(metadata.frames-1,Math.round(appliedFrame()));
    },true);
    detailCanvas.addEventListener("wheel",e=>{
      if(metadata&&!positionViewOnly()&&!e.ctrlKey&&!e.metaKey&&!pointers.size)seekReference(Math.min(metadata.frames-1,Math.max(0,center)));
    },{passive:true});
    spanObserver=new MutationObserver(paintDetailPosition);spanObserver.observe(detailCanvas,{attributes:true,attributeFilter:["data-span-frames"]});
    detailCanvas.addEventListener("pointerdown",e=>{
      if(e.pointerType==="mouse"&&e.button!==0)return;
      if(!pointers.size){cancelLive();liveHandled=false;multi=false;referenceDraft=null;gestureRevision=revision;const r=getRange();rangeAtStart=r?{...r}:null;}
      pointers.add(e.pointerId);
      if(pointers.size>1){cancelLive();multi=true;referenceDraft=null;if(dragRange){dragRange=null;onRangeCancel();}}
    });
    detailCanvas.addEventListener("pointerup",e=>{
      if(!pointers.delete(e.pointerId))return;
      if(!multi&&gestureRevision===revision&&dragRange&&!getViewOnly()){const r=dragRange;dragRange=null;onRangeCommit(r);}
      else if(!liveHandled&&!multi&&gestureRevision===revision&&referenceDraft!==null&&metadata&&!positionViewOnly())seekReference(referenceDraft);
      else if(dragRange){dragRange=null;onRangeCancel();}
      if(!pointers.size){referenceDraft=null;multi=false;rangeAtStart=null;}
    });
    for(const event of ["pointercancel","lostpointercapture"])detailCanvas.addEventListener(event,e=>{
      if(!pointers.delete(e.pointerId))return;
      cancelLive();referenceDraft=null;multi=true;
      if(dragRange){dragRange=null;onRangeCancel();refreshDetail(true);}
    });
  }
  function finishMove(commit){
    if(!moveGesture)return;
    const g=moveGesture;moveGesture=null;
    const draft=dragRange;dragRange=null;
    if(commit&&g.revision===revision&&draft&&!getViewOnly())onRangeCommit(draft);
    else onRangeCancel();
    try{if(moveHandle.hasPointerCapture(g.id))moveHandle.releasePointerCapture(g.id);}catch{}
    paint();editor?.refresh(true);
  }
  if(moveHandle){
    moveHandle.addEventListener("pointerdown",e=>{
      const r=getRange();if(!metadata||!r||getViewOnly()||moveGesture||e.button!==0)return;
      e.preventDefault();moveGesture={id:e.pointerId,x:e.clientX,range:{...r},revision};
      moveHandle.setPointerCapture(e.pointerId);
    });
    moveHandle.addEventListener("pointermove",e=>{
      const g=moveGesture;if(!g||g.id!==e.pointerId)return;
      if(g.revision!==revision||getViewOnly()){finishMove(false);return;}
      const delta=Math.round((e.clientX-g.x)*metadata.frames/Math.max(1,canvas.clientWidth));
      dragRange=onRangeMoveDraft(delta,g.range);paint();editor?.refresh(true);
    });
    moveHandle.addEventListener("pointerup",e=>{if(moveGesture?.id===e.pointerId)finishMove(true);});
    for(const event of ["pointercancel","lostpointercapture"])moveHandle.addEventListener(event,e=>{if(moveGesture?.id===e.pointerId)finishMove(false);});
    moveHandle.addEventListener("keydown",e=>{
      const r=getRange();if(!metadata||!r||getViewOnly()||!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
      e.preventDefault();
      const step=e.shiftKey?1:Math.max(1,Math.round(metadata.frames/100));
      const delta=e.key==="Home"?-r.start:e.key==="End"?metadata.frames-r.end:e.key==="ArrowLeft"?-step:step;
      const draft=onRangeMoveDraft(delta,r);if(draft)onRangeCommit(draft);
    });
  }
  function startOverview(candidate=reader){
    if(!candidate||disposed||work?.reader===candidate)return;
    if(overviewAction)overviewAction.disabled=true;
    const job={reader:candidate};work=job;
    job.promise=buildWaveformOverview(candidate,{isSourceCurrent:()=>!disposed&&reader===candidate,
      onStart:()=>{paint(true);setOverviewStatus("全体波形を計算中");},
      onBins:(start,end,bin)=>{editor?.refreshOverview(start,end,bin);paint(true);},
      onComplete:()=>{paint(true);const complete=candidate.overviewPeaks?.every(Boolean);
        setOverviewStatus(complete?"":"未取得区間あり");if(overviewAction)overviewAction.hidden=!!complete||!deferred;if(overviewActions)overviewActions.hidden=!!complete||!deferred;}
    }).catch(()=>{if(reader===candidate){canvas.dataset.ready="unavailable";setOverviewStatus("全体波形を取得できません");}})
      .finally(()=>{if(work===job){work=null;if(overviewAction)overviewAction.disabled=false;}});
  }
  if(overviewAction)overviewAction.onclick=()=>startOverview();
  function setSeries(next,name=series){
    if(!next){
      if(!metadata)return;
      cancelLive();finishMove(false);reader=null;metadata=null;revision=-1;seriesName=null;work=null;dragRange=null;onRangeCancel();
      editor?.setSource(null,48000);
      lastDetailProjection=null;
      if(detailPosition){detailPosition.hidden=true;delete detailPosition.dataset.frame;}
      if(overviewViewport)overviewViewport.hidden=true;
      const detailCanvas=root.querySelector("[data-detail]");
      if(detailCanvas){detailCanvas.getContext("2d").clearRect(0,0,detailCanvas.width,detailCanvas.height);delete detailCanvas.dataset.spanFrames;detailCanvas.removeAttribute("aria-valuenow");detailCanvas.removeAttribute("aria-valuemax");detailCanvas.removeAttribute("aria-valuetext");}
      canvas.removeAttribute("aria-valuenow");canvas.removeAttribute("aria-valuemax");
      if(overviewAction)overviewAction.hidden=true;
      if(overviewActions)overviewActions.hidden=true;
      canvas.getContext("2d").clearRect(0,0,canvas.width,canvas.height);canvas.dataset.ready="0";
      range.hidden=true;position.hidden=true;if(moveHandle)moveHandle.hidden=true;
      return;
    }
    if(next.seriesRevision===revision&&name===seriesName)return;
    cancelLive();finishMove(false);
    if(dragRange){dragRange=null;onRangeCancel();}
    lastDetailProjection=null;
    revision=next.seriesRevision;metadata=next;seriesName=name;position.hidden=false;
    // A bounded view of already prepared finite PCM is not lazy convolution.
    deferred=!!overviewAction&&next.bounded&&next.basis!=="prepared-material"&&name==="wet";
    center=Math.min(next.frames-1,Math.round(appliedFrame()));
    const candidate={sourceFrames:next.frames,windowFrames:65536,maxReadFrames:65536,async read(start,count){
      const result=await engine.analysis.readWave({series:name,start,frames:count});
      if(result.status!=="accepted"||reader!==candidate)throw Error("stale PCM");
      return result.data;
    }};
    reader=candidate;work=null;
    if(overviewAction){overviewAction.hidden=!deferred;overviewAction.disabled=false;}if(overviewActions)overviewActions.hidden=!deferred;
    setOverviewStatus(deferred?"全体未計算 · 拡大波形は局所読取":"");
    editor?.setSource(reader,next.sampleRate);paint(true);
    if(!deferred)startOverview(candidate);
  }
  const seek=frame=>{
    if(!metadata)return;frame=Math.max(0,Math.min(metadata.frames-1,Math.round(frame)));
    if(detail){center=frame;refreshDetail(true);paint();seekReference(frame);}
    else seekReference(frame);
  };
  canvas.addEventListener("pointerdown",e=>{if(!metadata)return;const rect=canvas.getBoundingClientRect();seek((e.clientX-rect.left)/rect.width*metadata.frames);});
  canvas.addEventListener("keydown",e=>{if(!metadata||!navigationKey(e))return;
    const step=e.shiftKey?1:Math.max(1,Math.round(metadata.frames/100));
    const frame=e.key==="Home"?0:e.key==="End"?metadata.frames-1:(detail&&positionViewOnly()?center:appliedFrame())+(e.key==="ArrowLeft"?-step:step);
    e.preventDefault();seek(frame);});
  const observer=new ResizeObserver(()=>{paint(true);refreshDetail(true);});observer.observe(root);
  function viewport(){
    if(!metadata||!editor)return null;
    const span=editor.spanFrames;
    return {series:seriesName,seriesRevision:revision,start:Math.max(0,Math.floor(center-span/2)),end:Math.min(metadata.frames,Math.ceil(center+span/2))};
  }
  return {setSeries,viewport,centerAtFrame(frame){if(!metadata||!detail)return;center=Math.max(0,Math.min(metadata.frames-1,Math.round(frame)));refreshDetail(true);paint();},refresh(){
    if(positionViewOnly()||!canLiveScrub())cancelLive();
    const frame=appliedFrame();
    // Reuse ATF cached shift/delta paint; center the applied head on every display frame.
    if(metadata&&editor&&!positionViewOnly()&&!pointers.size&&!moveGesture&&!dragRange&&!liveGesture)
      center=Math.min(metadata.frames-1,Math.round(frame));
    refreshDetail();paint();
  },dispose(){cancelLive();finishMove(false);disposed=true;reader=null;observer.disconnect();spanObserver?.disconnect();editor?.setSource(null,48000);}};
}
