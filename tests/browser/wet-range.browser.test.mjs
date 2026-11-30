import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("Wet waveform endpoint drag changes only the applied Wet repeat range",async()=>{
  const port=18794,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto("http://127.0.0.1:"+port+"/app/"))?.ok();}catch{}
      if(!ready)await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(ready);
    // The ordinary detail toggle exists on the subsequent operation-shell
    // branch; exercise the real comparison control on either merge order.
    if(await page.$("#detail-toggle"))await page.click("#detail-toggle");
    await page.evaluate(()=>{
      document.querySelector("#source").value="sine";
      document.querySelector("#ir").value="delay";
      document.querySelector("#ir-length").value=".1";
    });
    await page.click("#prepare");
    const idle=()=>page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:15000});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true");await idle();
    await page.click('[data-mode="wet-buffer"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="wet-buffer"]').getAttribute("aria-pressed")==="true");await idle();
    const field=async(id,v)=>{await page.$eval("#"+id,(e,v)=>{e.value=String(v);e.dispatchEvent(new Event("change"));},v);await idle();};
    const initial=await page.evaluate(()=>({start:Number(document.querySelector("#wet-range-start").value),end:Number(document.querySelector("#wet-range-end").value),max:Number(document.querySelector("#wet-seek").max)}));
    const sec=frame=>initial.start+(initial.end-initial.start)*frame/(initial.max+1);
    const a=Math.round((initial.max+1)*.25),b=Math.round((initial.max+1)*.55),center=Math.round((a+b)/2);
    await field("wet-range-start",sec(a));await field("wet-range-end",sec(b));await field("wet-seek",center);
    await page.$eval("#wet-repeat",e=>{e.checked=true;e.dispatchEvent(new Event("change"));});await idle();
    const source=await page.evaluate(()=>["source-seek","source-range-start","source-range-end","source-speed"].map(id=>document.getElementById(id).value));
    await page.$eval("#wet-wave-detail",e=>e.scrollIntoView({block:"center"}));
    const g=await page.evaluate(()=>{
      const c=document.querySelector("#wet-wave-detail"),r=c.getBoundingClientRect(),a=document.querySelector("#wet-wave-a-marker"),m=a.getBoundingClientRect();
      return {hidden:a.hidden,x:m.x+m.width/2,y:r.y+r.height*.6,left:r.left,w:r.width,span:Number(c.dataset.spanFrames),center:Number(c.getAttribute("aria-valuenow"))};
    });
    assert.equal(g.hidden,false,JSON.stringify(g));
    const x=Math.max(g.left+5,g.x-g.w*.08);
    const expected=Math.round(Math.max(0,g.center+(x-g.left-g.w/2)*g.span/g.w));
    assert.ok(g.x-x>3);
    await page.mouse.move(g.x,g.y);await page.mouse.down();
    assert.equal(await page.$eval("#wet-wave-detail-wrap",e=>e.dataset.interaction),"a");
    await page.mouse.move(x,g.y,{steps:5});await page.mouse.up();
    await page.waitForFunction((target,tolerance)=>Math.abs(Number(document.querySelector("#wet-range-start").value)-target)<tolerance&&!document.querySelector("#play").disabled,{},sec(expected),(initial.end-initial.start)*g.span/(g.w*(initial.max+1))*3);
    const actual=await page.evaluate(()=>({start:Number(document.querySelector("#wet-range-start").value),end:Number(document.querySelector("#wet-range-end").value),label:document.querySelector("#wet-range-applied").textContent,source:["source-seek","source-range-start","source-range-end","source-speed"].map(id=>document.getElementById(id).value)}));
    assert.ok(actual.start<sec(a));assert.ok(Math.abs(actual.end-sec(b))<.0001);assert.match(actual.label,/^反復中:/);
    assert.deepEqual(actual.source,source);
    await page.click("#play");await idle();
    const samples=await page.evaluate(async()=>{
      const values=[];for(let i=0;i<65;i++){await new Promise(r=>setTimeout(r,15));values.push(Number(document.querySelector("#wet-seek").value));}return values;
    });
    const start=Math.round((actual.start-initial.start)*(initial.max+1)/(initial.end-initial.start));
    assert.ok(samples.every(v=>v>=start&&v<b),JSON.stringify(samples));
    assert.ok(samples.some((v,i)=>i&&v<samples[i-1]),JSON.stringify(samples));
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
