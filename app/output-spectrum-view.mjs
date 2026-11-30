import {createSpectrumPlot} from "./spectrum-plot.mjs";

export function createOutputSpectrumView({canvas,summary}){
  if(!canvas||!summary)throw TypeError("output spectrum elements are required");
  const plot=createSpectrumPlot(canvas);
  let analysers=[],frequencyData=[],request=0,lastSummaryAt=0,running=false,lastMeasurement="";

  function frame(now){
    request=0;
    if(!running||!analysers.length)return;
    if(canvas.clientWidth>0&&canvas.clientHeight>0){
      const nyquist=analysers[0].context.sampleRate/2,maxHz=Math.min(20000,nyquist);
      if(frequencyData.length!==analysers.length||frequencyData.some((data,index)=>data.length!==analysers[index].frequencyBinCount))
        frequencyData=analysers.map(analyser=>new Float32Array(analyser.frequencyBinCount));
      analysers.forEach((analyser,index)=>analyser.getFloatFrequencyData(frequencyData[index]));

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
      plot.paint({maxHz,series:[{data:frequencyData,binHz:nyquist/binCount,color:"#66e0bf"}]});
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
