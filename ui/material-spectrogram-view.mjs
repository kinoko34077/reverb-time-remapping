import {createPCMSpectrum} from "../shared/atf/pcm-spectrum.mjs";
import {spectrumFrequencyAt,spectrumFrequencyFraction} from "./spectrum-plot.mjs";

// Applied material or bounded API-provided analysis. Sampled STFT overview, not a
// reconstruction, not a continuously rendered post-effect output.
const MAX_COLUMNS=128,ROWS=144,FFT=2048;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
export function spectrogramColumnFrame(column,columns,start,end){
  return Math.min(end-1,start+Math.floor((column+.5)*(end-start)/columns));
}
// Keep the display viewport exact. Only the analysis cells are aligned to
// absolute material samples; a fixed hop lets adjacent views share results.
function analysisGrid(start,end,length,aligned){
  const span=end-start;
  if(!aligned||span<=MAX_COLUMNS||span===length)
    return {start,end,columns:Math.min(MAX_COLUMNS,span)};
  const hop=Math.ceil(span/(MAX_COLUMNS-2));
  let a=Math.floor(start/hop)*hop,b=Math.ceil(end/hop)*hop;
  if(b>length){b=length;a=b-Math.ceil((b-start)/hop)*hop;}
  if(a<0||b<=a||(b-a)/hop>MAX_COLUMNS)
    return {start,end,columns:Math.min(MAX_COLUMNS,span)};
  return {start:a,end:b,columns:(b-a)/hop};
}
export function spectrogramRowBin(row,rows,maxHz,binHz,bins){
  return clamp(Math.round(spectrumFrequencyAt(1-(row+.5)/rows,maxHz)/binHz),1,bins-1);
}
export function createMaterialSpectrogramView({canvas,summary,measurement,details,getOperation=()=>"measure",onTimeEdit=()=>{}}){
  const ctx=canvas.getContext("2d"),image=document.createElement("canvas"),imageCtx=image.getContext("2d");
  const margin={left:36,right:8,top:8,bottom:24};
  let current=null,request=0,flight=null,closed=false,selection=null,gesture=null,appliedFrame=null,appliedRange=null;
  const sameMaterial=(a,b)=>!!a?.pcm&&!!b?.pcm&&a.origin===b.origin&&a.label===b.label&&
    a.pcm.sampleRate===b.pcm.sampleRate&&!!a.readSpectrogram===!!b.readSpectrogram&&
    (a.pcm===b.pcm||(a.pcm.seriesRevision!==undefined&&a.pcm.seriesRevision===b.pcm.seriesRevision&&a.pcm.domain===b.pcm.domain));
  const visible=()=>!closed&&!document.hidden&&details.open&&canvas.clientWidth>0&&canvas.clientHeight>0;
  function geometry(){
    const rect=canvas.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);
    if(rect.width<1||rect.height<1)return null;
    const w=Math.max(1,Math.round(rect.width*dpr)),h=Math.max(1,Math.round(rect.height*dpr));
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    ctx.setTransform(dpr,0,0,dpr,0,0);
    return {rect,left:margin.left,right:rect.width-margin.right,top:margin.top,bottom:rect.height-margin.bottom};
  }
  function timeAt(frame){return (current.origin+frame)/current.pcm.sampleRate;}
  function format(db){return db===-Infinity?"−∞":Number.isFinite(db)?db.toFixed(1):"—";}
  function resetMeasurement(){
    measurement.textContent="時間・周波数をタッチして測定";
    for(const key of ["measureFrame","measureTime","measureHz","measureDb"])delete canvas.dataset[key];
  }
  function draw(){
    if(!visible())return;
    const g=geometry();if(!g||g.right<=g.left||g.bottom<=g.top)return;
    const {rect,left,right,top,bottom}=g;
    ctx.clearRect(0,0,rect.width,rect.height);ctx.fillStyle="#0a1e27";ctx.fillRect(0,0,rect.width,rect.height);
    if(!current?.pcm||!current.columns){resetMeasurement();return;}
    ctx.imageSmoothingEnabled=false;
    const displaySpan=current.end-current.start,gridSpan=current.grid.end-current.grid.start;
    ctx.save();ctx.beginPath();ctx.rect(left,top,right-left,bottom-top);ctx.clip();
    ctx.drawImage(image,left+(current.grid.start-current.start)/displaySpan*(right-left),top,
      gridSpan/displaySpan*(right-left),bottom-top);ctx.restore();
    ctx.font="10px system-ui,sans-serif";ctx.fillStyle="#bdd0d4";ctx.textBaseline="middle";ctx.textAlign="right";
    for(const hz of [20,100,1000,10000,20000]){
      if(hz>current.maxHz)continue;
      const y=bottom-spectrumFrequencyFraction(hz,current.maxHz)*(bottom-top);
      ctx.fillText(hz>=1000?hz/1000+"k":String(hz),left-4,y);
    }
    ctx.textBaseline="top";ctx.textAlign="center";
    for(let i=0;i<3;i++){
      const f=i/2,x=left+f*(right-left),sec=timeAt(current.start+f*(current.end-current.start));
      ctx.textAlign=i===0?"left":i===2?"right":"center";
      ctx.fillText(sec.toFixed(2)+"s",x,bottom+4);
    }
    const width=right-left,span=current.end-current.start;
    const at=f=>left+(f-current.start)/span*width;
    if(appliedRange){
      const a=clamp(at(appliedRange.start),left,right),b=clamp(at(appliedRange.end),left,right);
      ctx.fillStyle="#76bdca26";ctx.fillRect(a,top,Math.max(0,b-a),bottom-top);
    }
    if(Number.isFinite(appliedFrame)&&appliedFrame>=current.start&&appliedFrame<=current.end){
      const x=at(appliedFrame);ctx.strokeStyle="#ffd38a";ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();
    }
    if(gesture?.mode==="range"&&gesture.job===current){
      const x1=left+gesture.start*(right-left),x2=left+gesture.end*(right-left);
      ctx.fillStyle="#76bdca45";ctx.fillRect(Math.min(x1,x2),top,Math.abs(x2-x1),bottom-top);
    }
    if(!selection)return;
    const frame=current.start+selection.x*span;
    const col=clamp(Math.floor((frame-current.grid.start)/gridSpan*current.columns),0,current.columns-1),row=clamp(Math.floor(selection.y*ROWS),0,ROWS-1);
    const x=clamp(at(current.centers[col]),left,right),y=top+(row+.5)/ROWS*(bottom-top);
    ctx.strokeStyle="#fff";ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.moveTo(left,y);ctx.lineTo(right,y);ctx.stroke();
    const result=current.results[col];
    if(!result){
      resetMeasurement();measurement.textContent=result===null?"この窓のPCMは未取得":"計測中…";return;
    }
    const bin=spectrogramRowBin(row,ROWS,current.maxHz,result.binHz,result.db.length),hz=bin*result.binHz;
    const seconds=timeAt(result.centerFrame),db=result.db[bin];
    measurement.textContent=seconds.toFixed(4)+" s · "+hz.toFixed(1)+" Hz · "+format(db)+" dBFS";
    canvas.dataset.measureFrame=String(result.centerFrame);canvas.dataset.measureTime=String(seconds);
    canvas.dataset.measureHz=String(hz);canvas.dataset.measureDb=String(db);
  }
  function paintColumn(job,col,result){
    if(!result)return;
    const pixels=job.pixels.data;
    for(let row=0;row<ROWS;row++){
      const bin=spectrogramRowBin(row,ROWS,job.maxHz,result.binHz,result.db.length);
      const v=clamp((result.db[bin]+100)/100,0,1),at=(row*job.columns+col)*4;
      // Same teal-to-light presentation as Muse; fixed absolute dB scale,
      // not Muse's material-maximum normalization.
      pixels[at]=Math.round(8+227*Math.pow(v,1.6));
      pixels[at+1]=Math.round(18+227*Math.pow(v,1.15));
      pixels[at+2]=Math.round(24+201*v*v);pixels[at+3]=255;
    }
  }
  function publish(job){
    job.ready=job.results.filter(Boolean).length;
    job.next=job.results.findIndex(result=>result===undefined);
    imageCtx.putImageData(job.pixels,0,0);
    canvas.dataset.readyColumns=String(job.ready);canvas.dataset.columns=String(job.columns);
    canvas.dataset.analysis=job.next<0?(job.ready===job.columns?"ready":"partial"):"building";
    summary.textContent=job.label+" · "+job.ready+"/"+job.columns+" 窓";
    draw();schedule();
  }
  async function pump(){
    request=0;if(!visible()||!current?.pcm)return;
    const job=current,first=job.next;
    if(first<0)return;
    let after=first+1;
    while(after<job.columns&&after<first+4&&job.results[after]===undefined)after++;
    let batch=null;
    if(job.readSpectrogram){
      flight=job;
      try{const response=await job.readSpectrogram({start:job.grid.start,end:job.grid.end,columns:job.columns,columnStart:first,columnCount:after-first,fftFrames:FFT});
        if(response.status==="accepted")batch=response.data.results;
      }catch{}finally{if(flight===job)flight=null;}
    }
    if(closed||!sameMaterial(job,current)){schedule();return;}
    const target=current;
    for(let col=first;col<after;col++){
      const centerFrame=job.centers[col];
      const result=job.readSpectrogram?batch?.[col-first]:job.analyzer.measure({channels:job.pcm.channels,centerFrame});
      const index=target.centers.indexOf(centerFrame);
      if(index<0||target.results[index]!==undefined)continue;
      // Only a measured, matching sample center can survive a viewport move.
      // Failed reads may be retried in the new viewport, never as fake silence.
      if(result?.centerFrame===centerFrame){target.results[index]=result;paintColumn(target,index,result);}
      else if(target===job)target.results[index]=null;
    }
    publish(target);
  }
  function schedule(){if(!request&&visible()&&current?.pcm&&
    !sameMaterial(flight,current)&&current.next>=0)request=requestAnimationFrame(pump);}
  function update({pcm=null,series=null,readSpectrogram=null,start=0,end=0,origin=0,label="",reason="未準備"}={}){
    if(closed)return;
    const length=series?.frames??pcm?.channels?.[0]?.length??0;
    if(series&&readSpectrogram)pcm=series;
    if(!length||!Number.isFinite(pcm?.sampleRate)||pcm.sampleRate<=40){
      if(current?.pcm===null&&current.reason===reason)return;
      if(request){cancelAnimationFrame(request);request=0;}
      current={pcm:null,reason};selection=null;canvas.dataset.analysis="unavailable";
      delete canvas.dataset.windowStart;delete canvas.dataset.windowEnd;delete canvas.dataset.readyColumns;delete canvas.dataset.columns;resetMeasurement();summary.textContent=reason;draw();return;
    }
    start=clamp(Math.round(start),0,length-1);end=clamp(Math.round(end||length),start+1,length);
    canvas.dataset.windowStart=String(start);canvas.dataset.windowEnd=String(end);
    const previous=current,material={pcm,origin,label,readSpectrogram};
    const same=sameMaterial(previous,material),grid=analysisGrid(start,end,length,!!series&&!!readSpectrogram);
    if(same&&previous.grid.start===grid.start&&previous.grid.end===grid.end&&previous.columns===grid.columns){
      if(previous.start!==start||previous.end!==end){
        // A gesture is tied to the exact displayed coordinate, not the
        // analysis grid; a changed viewport invalidates the old gesture.
        previous.start=start;previous.end=end;gesture=null;selection=null;resetMeasurement();draw();
      }
      schedule();return;
    }
    if(request){cancelAnimationFrame(request);request=0;}
    const columns=grid.columns,maxHz=Math.min(20000,pcm.sampleRate/2);
    image.width=columns;image.height=ROWS;
    const pixels=imageCtx.createImageData(columns,ROWS);
    // Uncomputed/missing bins are grey, not silent PCM.
    for(let i=0;i<pixels.data.length;i+=4){pixels.data[i]=48;pixels.data[i+1]=48;pixels.data[i+2]=48;pixels.data[i+3]=255;}
    const centers=Array.from({length:columns},(_,col)=>spectrogramColumnFrame(col,columns,grid.start,grid.end));
    current={...material,start,end,grid,columns,centers,maxHz,pixels,results:Array(columns).fill(undefined),ready:0,next:0,
      analyzer:readSpectrogram?null:(same?previous.analyzer:createPCMSpectrum({sampleRate:pcm.sampleRate,fftFrames:FFT}))};
    if(same){
      const prior=new Map();
      for(let col=0;col<previous.columns;col++)
        if(previous.results[col])prior.set(previous.centers[col],col);
      for(let col=0;col<columns;col++){
        const old=prior.get(centers[col]);
        if(old===undefined)continue;
        current.results[col]=previous.results[old];
        // Same analysis center and sample rate: retain the already colored
        // pixels rather than evaluating the frequency map and colors again.
        for(let row=0;row<ROWS;row++){
          const from=(row*previous.columns+old)*4,to=(row*columns+col)*4;
          pixels.data.set(previous.pixels.data.subarray(from,from+4),to);
        }
      }
    }
    selection=null;resetMeasurement();publish(current);
  }
  function point(e){
    if(!current?.pcm)return;
    const g=geometry();if(!g)return;
    selection={x:clamp((e.clientX-g.rect.left-g.left)/(g.right-g.left),0,1),
      y:clamp((e.clientY-g.rect.top-g.top)/(g.bottom-g.top),0,1)};
    draw();
  }
  const fraction=e=>{
    const g=geometry();
    return g&&g.right>g.left?clamp((e.clientX-g.rect.left-g.left)/(g.right-g.left),0,1):null;
  };
  const frameAt=(job,x)=>Math.min(job.end-1,job.start+Math.floor(x*(job.end-job.start)));
  canvas.addEventListener("pointerdown",e=>{
    if(!current?.pcm||gesture)return;
    const x=fraction(e);if(x===null)return;
    canvas.setPointerCapture(e.pointerId);
    gesture={job:current,mode:getOperation(),pointerId:e.pointerId,start:x,end:x};
    point(e);
  });
  canvas.addEventListener("pointermove",e=>{
    if(gesture?.pointerId!==e.pointerId||gesture.job!==current)return;
    const x=fraction(e);if(x!==null)gesture.end=x;
    point(e);
  });
  canvas.addEventListener("pointerup",e=>{
    if(gesture?.pointerId!==e.pointerId)return;
    const g=gesture;gesture=null;
    const x=fraction(e);
    if(x===null||g.job!==current||g.mode!==getOperation()){draw();return;}
    point(e);
    const frame=frameAt(g.job,x),first=frameAt(g.job,g.start);
    if(g.mode==="position")onTimeEdit({mode:g.mode,frame,series:g.job.pcm});
    else if(g.mode==="range"&&first!==frame)onTimeEdit({mode:g.mode,start:Math.min(first,frame),end:Math.max(first,frame)+1,series:g.job.pcm});
  });
  const cancelGesture=()=>{gesture=null;draw();};
  canvas.addEventListener("pointercancel",cancelGesture);
  canvas.addEventListener("lostpointercapture",cancelGesture);
  canvas.addEventListener("keydown",e=>{
    if(!current?.pcm)return;
    if(e.key==="Enter"&&getOperation()==="position"&&selection){
      e.preventDefault();onTimeEdit({mode:"position",frame:frameAt(current,selection.x),series:current.pcm});return;
    }
    if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
    e.preventDefault();selection??={x:.5,y:.5};
    if(e.key==="ArrowLeft"||e.key==="ArrowRight")selection.x=clamp(selection.x+(e.key==="ArrowLeft"?-1:1)/current.columns,0,1);
    else selection.y=clamp(selection.y+(e.key==="ArrowUp"?-1:1)/ROWS,0,1);
    draw();
  });
  function onVisibility(){
    if(!visible()&&request){cancelAnimationFrame(request);request=0;}
    if(visible()){draw();schedule();}
  }
  details.addEventListener("toggle",onVisibility);document.addEventListener("visibilitychange",onVisibility);
  const resize=new ResizeObserver(onVisibility);resize.observe(canvas);
  return {update,get interacting(){return !!gesture;},setMarkers(frame,range){
    const next=range?{start:range.start,end:range.end}:null;
    if(frame===appliedFrame&&next?.start===appliedRange?.start&&next?.end===appliedRange?.end)return;
    appliedFrame=frame;appliedRange=next;
    if(Number.isFinite(frame))canvas.dataset.appliedFrame=String(frame);else delete canvas.dataset.appliedFrame;
    if(next){canvas.dataset.rangeStart=String(next.start);canvas.dataset.rangeEnd=String(next.end);}else{delete canvas.dataset.rangeStart;delete canvas.dataset.rangeEnd;}
    draw();
  },dispose(){
    closed=true;if(request)cancelAnimationFrame(request);request=0;current=null;flight=null;gesture=null;
    resize.disconnect();details.removeEventListener("toggle",onVisibility);document.removeEventListener("visibilitychange",onVisibility);
  }};
}
