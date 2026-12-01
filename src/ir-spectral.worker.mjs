import {renderIRSpectral} from "./ir-spectral.mjs";
import {renderContributionSchedule} from "./integrated-reference-session.mjs";
let ir=null;
self.onmessage=({data})=>{
  const {id,source,settings,operation,input}=data;
  try{
    if(source)ir=source;
    if(!ir)throw Error("IR未準備");
    const kernel=operation==="contribution-reference"?renderContributionSchedule(input,ir,settings.schedule,{delay:settings.delay}):renderIRSpectral(ir,settings);
    self.postMessage({id,kernel},kernel.channels.map(c=>c.buffer));
  }catch(error){self.postMessage({id,error:error.message});}
};
