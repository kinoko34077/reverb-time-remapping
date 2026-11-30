import {createPCMSpectrum} from "../shared/atf/pcm-spectrum.mjs";
import {createSpectrumPlot} from "./spectrum-plot.mjs";

// The comparison is the accepted finite PCM material, not the post-mix
// AudioNode signal. Independent axis and progressive routes must not be
// represented by an estimated separation of their mixed output.
export function createMaterialSpectrumView({canvas,summary,measurement}){
  const plot=createSpectrumPlot(canvas,{topDb:0}),colors=["#70baff","#ffbd70"];
  let pending=null,request=0,last=null,lastAt=0,analyzer=null,selectedHz=1000,hasSelection=false,closed=false;
  const visible=()=>!closed&&!document.hidden&&canvas.clientWidth>0&&canvas.clientHeight>0;
  const format=db=>db===-Infinity?"−∞":Number.isFinite(db)?db.toFixed(1):"—";
  function render(){
    if(!visible())return;
    const maxHz=last?.maxHz??20000;
    const series=last?.results?.map((result,index)=>({data:[result.db],binHz:result.binHz,color:colors[index]}))??[];
    let markerHz=null;
    if(last?.results&&hasSelection){
      const {binHz,db}=last.results[0],bin=Math.max(1,Math.min(db.length-1,Math.floor(maxHz/binHz),Math.round(selectedHz/binHz)));
      markerHz=bin*binHz;
      const [dry,wet]=last.results.map(result=>result.db[bin]);
      measurement.textContent=markerHz.toFixed(1)+" Hz · Dry "+format(dry)+" / Wet "+format(wet)+" dBFS";
      canvas.dataset.measureHz=String(markerHz);canvas.dataset.measureDryDb=String(dry);canvas.dataset.measureWetDb=String(wet);
      canvas.setAttribute("aria-valuenow",String(Math.round(markerHz)));
      canvas.setAttribute("aria-valuetext",measurement.textContent);
    }else{
      measurement.textContent="グラフに触れて測定";
      for(const key of ["measureHz","measureDryDb","measureWetDb"])delete canvas.dataset[key];
      canvas.removeAttribute("aria-valuetext");
    }
    plot.paint({series,maxHz,markerHz});
  }
  function pump(now){
    request=0;
    if(!visible()||!pending)return;
    const job=pending;
    if(job.running&&last?.session===job.session&&last?.mode===job.mode&&now-lastAt<100){
      request=requestAnimationFrame(pump);return;
    }
    pending=null;lastAt=now;
    const {session,mode,frame}=job;
    const dry=session?.signals?.dry,wet=session?.signals?.[mode];
    if(!dry||!wet||mode==="dry"||!["normal","reverse","ir-window","ir-spectral"].includes(mode)){
      last={session,mode};canvas.dataset.analysis="unavailable";
      summary.textContent=!session?"未準備":mode==="dry"?"バイパス中：Wet比較なし":"逐次・独立軸の計測は未対応";
      delete canvas.dataset.frame;render();return;
    }
    const n=dry.channels[0].length,sampleRate=dry.sampleRate;
    if(!analyzer||analyzer.sampleRate!==sampleRate)analyzer=createPCMSpectrum({sampleRate,fftFrames:2048});
    const centerFrame=Math.min(n-1,Math.max(0,Math.round(frame)));
    if(last?.session===session&&last?.mode===mode&&last.frame===centerFrame)return;
    const results=[dry,wet].map(pcm=>analyzer.measure({channels:pcm.channels,centerFrame}));
    if(results.some(result=>!result)){
      last={session,mode};canvas.dataset.analysis="unavailable";summary.textContent="計測データなし";delete canvas.dataset.frame;render();return;
    }
    last={session,mode,frame:centerFrame,results,maxHz:Math.min(20000,sampleRate/2)};
    canvas.dataset.analysis="ready";canvas.dataset.frame=String(centerFrame);canvas.dataset.binHz=String(analyzer.binHz);
    canvas.setAttribute("aria-valuemax",String(Math.floor(last.maxHz)));
    summary.textContent=session.timeline.timeAtFrame(centerFrame).toFixed(3)+" s · 2048 samples / ch最大";
    render();
  }
  function schedule(){if(!request&&pending&&visible())request=requestAnimationFrame(pump);}
  function update(session,mode,frame,running=false){
    if(!Number.isFinite(frame))frame=0;
    pending={session,mode,frame,running};schedule();
  }
  function point(e){
    if(!last?.results)return;
    selectedHz=plot.frequencyAt(e.clientX,last.maxHz);hasSelection=true;render();
  }
  canvas.addEventListener("pointerdown",e=>{canvas.setPointerCapture(e.pointerId);point(e);});
  canvas.addEventListener("pointermove",e=>{if(canvas.hasPointerCapture(e.pointerId))point(e);});
  canvas.addEventListener("keydown",e=>{
    if(!last?.results||!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
    e.preventDefault();hasSelection=true;
    selectedHz=e.key==="Home"?20:e.key==="End"?last.maxHz:selectedHz+(e.key==="ArrowLeft"?-1:1)*last.results[0].binHz*(e.shiftKey?10:1);
    selectedHz=Math.min(last.maxHz,Math.max(20,selectedHz));render();
  });
  const resize=new ResizeObserver(()=>{render();schedule();});resize.observe(canvas);
  const visibility=()=>{if(document.hidden&&request){cancelAnimationFrame(request);request=0;}else schedule();};
  document.addEventListener("visibilitychange",visibility);
  return {update,dispose(){closed=true;resize.disconnect();document.removeEventListener("visibilitychange",visibility);if(request)cancelAnimationFrame(request);pending=last=null;}};
}
