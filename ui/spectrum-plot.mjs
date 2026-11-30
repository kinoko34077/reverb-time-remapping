const clamp=(value,lo,hi)=>Math.min(hi,Math.max(lo,value));
export const spectrumFrequencyAt=(fraction,maxHz)=>10**(Math.log10(20)+clamp(fraction,0,1)*(Math.log10(maxHz)-Math.log10(20)));
export const spectrumFrequencyFraction=(hz,maxHz)=>(Math.log10(clamp(hz,20,maxHz))-Math.log10(20))/(Math.log10(maxHz)-Math.log10(20));

// Shared by the actual output analyser and finite material comparison.
// Frequency bins retain their physical spacing, including a Nyquist bin
// where supplied. Each pixel shows the maximum of the bins it covers.
export function createSpectrumPlot(canvas,{topDb=-20}={}){
  const context=canvas.getContext("2d");
  if(!context)throw Error("spectrum canvas is unavailable");
  const margin={left:36,right:8,top:8,bottom:24};
  const frequencies=[20,100,1000,10000,20000];
  const dbLevels=Array.from({length:Math.round((topDb+100)/20)+1},(_,i)=>-100+20*i);
  function drawAxes(width,height,maxHz){
    context.clearRect(0,0,width,height);
    context.fillStyle="#0a1e27";context.fillRect(0,0,width,height);
    const left=margin.left,top=margin.top,right=width-margin.right,bottom=height-margin.bottom;
    context.strokeStyle="#49616b";context.lineWidth=1;
    context.font="10px system-ui,sans-serif";context.fillStyle="#bdd0d4";
    context.textAlign="right";context.textBaseline="middle";
    for(const db of dbLevels){
      const y=bottom-(db+100)/(topDb+100)*(bottom-top);
      context.beginPath();context.moveTo(left,y);context.lineTo(right,y);context.stroke();
      context.fillText(String(db),left-4,y);
    }
    context.textAlign="center";context.textBaseline="top";
    const logMin=Math.log10(20),logMax=Math.log10(maxHz);
    for(const hz of frequencies){
      if(hz<20||hz>maxHz)continue;
      const x=left+(Math.log10(hz)-logMin)/(logMax-logMin)*(right-left);
      context.beginPath();context.moveTo(x,top);context.lineTo(x,bottom);context.stroke();
      context.fillText(hz>=1000?(hz/1000)+"k":String(hz),x,bottom+4);
    }
  }

  function resize(){
    const rect=canvas.getBoundingClientRect();
    if(rect.width<1||rect.height<1)return null;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    const width=Math.max(1,Math.round(rect.width*dpr)),height=Math.max(1,Math.round(rect.height*dpr));
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    context.setTransform(dpr,0,0,dpr,0,0);
    return {width:rect.width,height:rect.height};
  }


  function geometry(width,height,maxHz){
    const left=margin.left,right=width-margin.right,top=margin.top,bottom=height-margin.bottom;
    return {left,right,top,bottom,logMin:Math.log10(20),logMax:Math.log10(maxHz)};
  }
  function paint({series=[],maxHz=20000,markerHz=null}={}){
    const size=resize();if(!size)return false;
    const {width,height}=size,{left,right,top,bottom,logMin,logMax}=geometry(width,height,maxHz);
    if(right<=left||bottom<=top||!(maxHz>20))return false;
    drawAxes(width,height,maxHz);
    for(const group of series){
      const series=group.data,binHz=group.binHz,binCount=series[0]?.length??0;
      const maxBin=Math.min(binCount-1,Math.floor(maxHz/binHz));
      if(maxBin<1)continue;
      context.strokeStyle=group.color;context.lineWidth=1.5;context.beginPath();
      for(let x=0;x<=right-left;x++){
        const leftHz=10**(logMin+(x/Math.max(1,right-left))*(logMax-logMin));
        const rightHz=10**(logMin+(Math.min(x+1,right-left)/Math.max(1,right-left))*(logMax-logMin));
        let firstBin=clamp(Math.ceil(leftHz/binHz),1,maxBin);
        let lastBin=clamp(Math.floor(rightHz/binHz),1,maxBin);
        if(lastBin<firstBin){
          firstBin=lastBin=clamp(Math.round(((leftHz+rightHz)/2)/binHz),1,maxBin);
        }
        let db=-Infinity;
        for(let bin=firstBin;bin<=lastBin;bin++)
          for(const channel of series)db=Math.max(db,channel[bin]);
        if(!Number.isFinite(db))db=-100;
        const y=bottom-(clamp(Number.isFinite(db)?db:-100,-100,topDb)+100)/(topDb+100)*(bottom-top);
        if(x===0)context.moveTo(left+x,y);else context.lineTo(left+x,y);
      }
      context.stroke();
    }
    if(Number.isFinite(markerHz)){
      const x=left+(Math.log10(clamp(markerHz,20,maxHz))-logMin)/(logMax-logMin)*(right-left);
      context.strokeStyle="#ffffff";context.lineWidth=1;context.beginPath();context.moveTo(x,top);context.lineTo(x,bottom);context.stroke();
    }
    return true;
  }
  function frequencyAt(clientX,maxHz){
    const rect=canvas.getBoundingClientRect(),{left,right,logMin,logMax}=geometry(rect.width,rect.height,maxHz);
    return spectrumFrequencyAt((clientX-rect.left-left)/Math.max(1,right-left),maxHz);
  }
  return {paint,frequencyAt};
}
