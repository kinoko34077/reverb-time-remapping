import {buildWaveformOverview,drawOverviewPeaks,overviewNeedsResample} from "../shared/atf/waveform-range-peaks.mjs";

// UI adapter only: owner supplies peak measurement and Canvas rendering.
// A finite PCM material exposes views, not copies or a second audio buffer.
export function overviewReader(value){
  if(!value)return null;
  if(typeof value.read==="function")return {
    sourceFrames:value.sourceFrames,maxReadFrames:value.maxReadFrames,windowFrames:value.windowFrames,
    read:(...args)=>value.read(...args)
  };
  const channels=value.channels,frames=channels?.[0]?.length??0;
  if(!frames)return null;
  return {sourceFrames:frames,windowFrames:65536,
    async read(startFrame,count){return {startFrame,channels:channels.map(c=>c.subarray(startFrame,startFrame+count))};}};
}

export function createOverviewView({prefix,editor,onSeek,getFrame,getRange}){
  const canvas=document.getElementById(prefix+"-overview");
  if(!canvas)return null;
  const container=canvas.parentElement,position=container.querySelector("[data-overview-position]"),
    rangeMarker=container.querySelector("[data-overview-range]"),label=container.querySelector("[data-overview-status]"),
    viewport=container.querySelector("[data-overview-viewport]"),detail=document.getElementById(prefix+"-detail");
  let reader=null,revision=0,disposed=false,work=null,raf=0,failed=false;
  const visible=()=>!disposed&&canvas.isConnected&&canvas.clientWidth>0&&canvas.clientHeight>0;
  const current=(candidate,token)=>!disposed&&reader===candidate&&revision===token;
  function paint(){
    raf=0;if(!visible())return;
    drawOverviewPeaks(canvas,reader?.overviewPeaks,{source:reader,cssHeight:canvas.clientHeight,minWidth:1});
    const bins=reader?.overviewBinCount??0,ready=reader?.overviewPeaks?.filter(Boolean).length??0;
    label.textContent=!reader?"未準備":ready===bins&&bins?"全体":failed?"一部未取得":"全体 "+ready+"/"+bins;
  }
  function schedule(){if(!raf&&visible())raf=requestAnimationFrame(paint);}
  function build(){
    if(!reader||work||failed||!visible()||!overviewNeedsResample(reader))return;
    const candidate=reader,token=revision;
    work=buildWaveformOverview(candidate,{
      isSourceCurrent:()=>current(candidate,token)&&visible(),
      onStart:schedule,
      onBins:(start,end,bin)=>{if(current(candidate,token)){editor.refreshOverview(start,end,bin);schedule();}},
      onComplete:()=>{if(current(candidate,token)){failed=overviewNeedsResample(candidate);schedule();}}
    }).catch(()=>{if(current(candidate,token)){failed=true;schedule();}})
      .finally(()=>{if(current(candidate,token)){work=null;if(visible()&&!failed)build();}});
  }
  function projectViewport(){
    if(!reader){viewport.hidden=true;return;}
    const n=reader.sourceFrames,span=Number(detail.dataset.spanFrames),center=Number(detail.getAttribute("aria-valuenow"));
    if(!(span>0)||!Number.isFinite(center)){viewport.hidden=true;return;}
    const start=Math.max(0,Math.min(n,center-span/2)),end=Math.max(start,Math.min(n,center+span/2));
    viewport.hidden=false;viewport.style.left=(100*start/n)+"%";viewport.style.width=(100*(end-start)/n)+"%";
  }
  const viewportObserver=new MutationObserver(projectViewport);
  viewportObserver.observe(detail,{attributes:true,attributeFilter:["data-span-frames","aria-valuenow"]});
  function refresh(){
    if(!visible())return;
    build();projectViewport();
    if(!reader)return;
    const n=reader.sourceFrames,frame=Math.min(n-1,Math.max(0,Math.round(getFrame())));
    position.style.left=(100*frame/n)+"%";
    const range=getRange?.();
    rangeMarker.hidden=!range;
    if(range){
      rangeMarker.style.left=(100*Math.max(0,range.start)/n)+"%";
      rangeMarker.style.width=(100*Math.max(0,Math.min(n,range.end)-Math.max(0,range.start))/n)+"%";
    }
    canvas.setAttribute("aria-valuemax",String(n-1));
    canvas.setAttribute("aria-valuenow",String(frame));
  }
  function seek(frame){
    if(!reader)return;
    onSeek(Math.min(reader.sourceFrames-1,Math.max(0,Math.round(frame))));
    refresh();
  }
  canvas.addEventListener("click",e=>{
    if(!reader)return;
    const rect=canvas.getBoundingClientRect();
    seek((e.clientX-rect.left)/rect.width*reader.sourceFrames);
  });
  canvas.addEventListener("keydown",e=>{
    if(!reader)return;
    const step=Math.max(1,Math.round(reader.sourceFrames/100)),frame=getFrame();
    const next=e.key==="Home"?0:e.key==="End"?reader.sourceFrames-1:
      e.key==="ArrowLeft"?frame-step:e.key==="ArrowRight"?frame+step:null;
    if(next!==null){e.preventDefault();seek(next);}
  });
  const resize=new ResizeObserver(()=>{schedule();refresh();});resize.observe(canvas);
  return {setReader(value){
    revision++;reader=value;work=null;failed=false;
    schedule();refresh();
  },refresh,dispose(){
    disposed=true;revision++;reader=null;resize.disconnect();viewportObserver.disconnect();
    if(raf)cancelAnimationFrame(raf);raf=0;
  }};
}
