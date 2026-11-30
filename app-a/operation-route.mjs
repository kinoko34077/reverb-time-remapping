// RTR-specific mapping between experiment factors and existing DSP routes.
// View transitions do not invoke this mapping to load audio.
const routes=Object.freeze({
  normal:{target:"input",strategy:"identity",placement:"forward"},
  reverse:{target:"input",strategy:"identity",placement:"reverse"},
  "ir-window":{target:"input",strategy:"raw",placement:"forward"},
  "ir-spectral":{target:"input",strategy:"spectral",placement:"forward"},
  "wet-buffer":{target:"wet",strategy:"raw",placement:"forward"},
  "wet-spectral":{target:"wet",strategy:"spectral",placement:"forward"}
});
export function routeFactors(route){return {...(Object.hasOwn(routes,route)?routes[route]:routes.normal)};}
export function routeFromFactors({target,strategy,placement}){
  return Object.keys(routes).find(key=>{
    const r=routes[key];return r.target===target&&r.strategy===strategy&&r.placement===placement;
  })??null;
}
export function restoreWetRoute(preferred,available){
  if(Object.hasOwn(routes,preferred)&&available.includes(preferred))return preferred;
  return available.includes("normal")?"normal":Object.keys(routes).find(key=>available.includes(key))??null;
}
