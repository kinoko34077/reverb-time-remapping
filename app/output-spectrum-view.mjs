const clamp=(value,lo,hi)=>Math.min(hi,Math.max(lo,value));

export function createOutputSpectrumView({canvas,summary}){
  if(!canvas||!summary)throw TypeError("output spectrum elements are required");
  const context=canvas.getContext("2d");
  if(!context)throw Error("output spectrum canvas is unavailable");
  let analysers=[],frequencyData=[],request=0,lastSummaryAt=0,running=false,lastMeasurement="";
  const margin={left:36,right:8,top:8,bottom:24};
  const frequencies=[20,100,1000,10000,20000];
  const dbLevels=[-100,-80,-60,-40,-20];

  function drawAxes(width,height,maxHz){
    context.clearRect(0,0,width,height);
    context.fillStyle="#0a1e27";context.fillRect(0,0,width,height);
    const left=margin.left,top=margin.top,right=width-margin.right,bottom=height-margin.bottom;
    context.strokeStyle="#49616b";context.lineWidth=1;
    context.font="10px system-ui,sans-serif";context.fillStyle="#bdd0d4";
    context.textAlign="right";context.textBaseline="middle";
    for(const db of dbLevels){
      const y=bottom-(db+100)/80*(bottom-top);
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

  function frame(now){
    request=0;
    if(!running||!analysers.length)return;
    const size=resize();
    if(size){
      const {width,height}=size,nyquist=analysers[0].context.sampleRate/2;
      const maxHz=Math.min(20000,nyquist),left=margin.left,top=margin.top;
      const right=width-margin.right,bottom=height-margin.bottom;
      const logMin=Math.log10(20),logMax=Math.log10(maxHz);
      if(frequencyData.length!==analysers.length||frequencyData.some((data,index)=>data.length!==analysers[index].frequencyBinCount))
        frequencyData=analysers.map(analyser=>new Float32Array(analyser.frequencyBinCount));
      analysers.forEach((analyser,index)=>analyser.getFloatFrequencyData(frequencyData[index]));
      drawAxes(width,height,maxHz);
      context.strokeStyle="#66e0bf";context.lineWidth=1.5;context.beginPath();
      let peakDb=-Infinity,peakHz=0,peakChannel=0;
      const binCount=frequencyData[0].length;
      const minBin=Math.max(1,Math.ceil(20/nyquist*binCount));
      const maxBin=Math.min(binCount-1,Math.floor(maxHz/nyquist*binCount));
      for(let bin=minBin;bin<=maxBin;bin++){
        for(let channel=0;channel<frequencyData.length;channel++){
          const db=frequencyData[channel][bin];
          if(Number.isFinite(db)&&db>peakDb){peakDb=db;peakHz=bin*nyquist/binCount;peakChannel=channel;}
        }
      }
      for(let x=0;x<=right-left;x++){
        const leftHz=10**(logMin+(x/Math.max(1,right-left))*(logMax-logMin));
        const rightHz=10**(logMin+(Math.min(x+1,right-left)/Math.max(1,right-left))*(logMax-logMin));
        let firstBin=clamp(Math.ceil(leftHz/nyquist*frequencyData.length),1,maxBin);
        let lastBin=clamp(Math.floor(rightHz/nyquist*frequencyData.length),1,maxBin);
        if(lastBin<firstBin){
          firstBin=lastBin=clamp(Math.round(((leftHz+rightHz)/2)/nyquist*frequencyData.length),1,maxBin);
        }
        let db=-Infinity;
        for(let bin=firstBin;bin<=lastBin;bin++)
          for(const channel of frequencyData)db=Math.max(db,channel[bin]);
        if(!Number.isFinite(db))db=-100;
        const y=bottom-(clamp(Number.isFinite(db)?db:-100,-100,-20)+100)/80*(bottom-top);
        if(x===0)context.moveTo(left+x,y);else context.lineTo(left+x,y);
      }
      context.stroke();
      if(now-lastSummaryAt>500){
        lastMeasurement=peakDb<=-95?"出力は無音または極小":
          `最大成分 ${peakHz<1000?Math.round(peakHz)+" Hz":+(peakHz/1000).toFixed(2)+" kHz"} · ${peakDb.toFixed(0)} dBFS (${peakChannel===0?"L":"R"})`;
        summary.textContent=lastMeasurement;
        lastSummaryAt=now;
      }
    }
    request=requestAnimationFrame(frame);
  }

  return {
    start(nextAnalysers){
      if(!nextAnalysers)return;
      analysers=Array.isArray(nextAnalysers)?nextAnalysers:[nextAnalysers];running=true;
      if(!lastMeasurement)summary.textContent="測定中…";
      if(frequencyData.length!==analysers.length||frequencyData.some((data,index)=>data.length!==analysers[index].frequencyBinCount))
        frequencyData=analysers.map(analyser=>new Float32Array(analyser.frequencyBinCount));
      if(!request)request=requestAnimationFrame(frame);
    },
    stop(){running=false;if(request){cancelAnimationFrame(request);request=0;}
      if(lastMeasurement)summary.textContent="停止 · "+lastMeasurement;},
    dispose(){this.stop();analysers=[];frequencyData=[];}
  };
}
