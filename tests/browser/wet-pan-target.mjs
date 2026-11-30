// Test-side adapter for the existing ATF editor's 24 CSS px handle hit
// radius. Select an actual pan/tap location, not an overlapping range handle.
export async function wetPanTarget(page,{preferred=.5,min=.15,max=.85}={}){
  return page.evaluate(({preferred,min,max})=>{
    const canvas=document.querySelector("#wet-wave-detail"),r=canvas.getBoundingClientRect();
    const positions=["wet-wave-a-marker","wet-wave-b-marker"].map(id=>parseFloat(document.getElementById(id).style.left)).filter(Number.isFinite);
    const candidates=Array.from({length:81},(_,i)=>r.width*(min+(max-min)*i/80))
      .filter(x=>positions.every(marker=>Math.abs(x-marker)>28))
      .sort((a,b)=>Math.abs(a-r.width*preferred)-Math.abs(b-r.width*preferred));
    if(!candidates.length)throw Error("Wet波形に端点と競合しない操作点がない");
    return {x:r.x+candidates[0],y:r.y+r.height/2,w:r.width};
  },{preferred,min,max});
}
