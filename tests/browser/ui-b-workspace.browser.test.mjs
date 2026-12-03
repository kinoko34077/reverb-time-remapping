import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("B real entry preserves audio and state across detail, errors, A/B and narrow layouts",async()=>{
  const port=18794,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    let ready=false;
    for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/app-b/"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    await page.evaluate(async()=>{const m=await import("/app-b/main.mjs");window.e=m.engine;});
    const applied=()=>page.evaluate(()=>e.getState().applied);
    const field=(selector,value)=>page.$eval(selector,(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("change"));},value);
    for(const selector of ["[data-source-file]","[data-ir-file]"]){
      const accept=await page.$eval(selector,el=>el.accept.split(","));
      for(const extension of [".mp3",".wav",".m4a",".aac",".ogg",".flac"])assert.ok(accept.includes(extension));
    }
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>e.getState().applied?.materials.source.kind==="sine");
    await page.click("[data-source-params] > summary");
    await field("[data-source-duration]",8);
    await page.waitForFunction(()=>e.getState().applied.source.frames===384000);
    await page.click('[data-action="play"]');
    await page.waitForFunction(()=>e.getState().transport.running&&e.getState().transport.position.frame>4096);
    const clockWork=await page.evaluate(async()=>{
      let serializations=0,prior=0,progress=0,redundant=0;
      const original=JSON.stringify;
      JSON.stringify=function(value,...rest){
        if(Array.isArray(value)&&value[0]?.materials&&value[0]?.mix)serializations++;
        return original.call(this,value,...rest);
      };
      const stop=e.subscribe(()=>{prior=serializations;},{onProgress:()=>{
        progress++;if(serializations!==prior)redundant++;prior=serializations;
      }});
      try{await new Promise(resolve=>setTimeout(resolve,300));return {progress,redundant};}
      finally{stop();JSON.stringify=original;}
    });
    assert.ok(clockWork.progress>0,JSON.stringify(clockWork));
    assert.equal(clockWork.redundant,0,"ordinary clock events do not serialize full workspace settings");
    const before=await page.evaluate(()=>({revision:e.getState().applied.revision,frame:e.getState().transport.position.frame,mix:e.getState().applied.mix}));
    await page.click('[data-action="detail"]');assert.equal(await page.$eval(".experiment",el=>el.hidden),false);
    await page.click('[data-action="detail"]');assert.equal(await page.$eval(".experiment",el=>el.hidden),true);
    assert.equal((await applied()).revision,before.revision);
    await page.waitForFunction(frame=>e.getState().transport.position.frame>frame,{},before.frame);
    // Invalid generated parameter is rejected locally, actual state is unchanged.
    const invalidStatus=await page.$eval("[data-source-frequency]",el=>{
      el.value="0";el.dispatchEvent(new Event("change"));return document.querySelector("[data-status]").textContent;
    });
    assert.match(invalidStatus,/範囲外/);
    assert.equal((await applied()).revision,before.revision);
    // A real bad file goes through the same file input and API as user files.
    await page.$eval("[data-source-file]",el=>{
      const dt=new DataTransfer();dt.items.add(new File(["not audio"],"invalid.wav",{type:"audio/wav"}));el.files=dt.files;el.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>e.getState().error?.scope==="preparation");
    assert.equal((await applied()).materials.source.kind,"sine");
    assert.match(await page.$eval("[data-source-name]",el=>el.textContent),/invalid\.wav.*適用中: sine/);
    assert.equal(await page.evaluate(()=>e.getState().transport.running),true);
    await page.select("[data-source]","sine");
    await page.waitForFunction(()=>!e.getState().error&&e.getState().applied.materials.source.kind==="sine");
    await page.click('[data-action="pause"]');
    await page.waitForFunction(()=>!e.getState().transport.running);
    await field("[data-wet]",37.5);
    await page.waitForFunction(()=>Math.abs(e.getState().applied.mix.wet-.375)<1e-9);
    // Save through the owner API; the real view receives availability via
    // subscription, without the button handler forcing a full repaint.
    await page.evaluate(()=>e.compare.save("A"));
    await page.waitForFunction(()=>!document.querySelector('[data-action="recall-a"]').disabled);
    const repeats=await page.evaluate(async()=>{
      let count=0;const observer=new MutationObserver(records=>count+=records.length);
      observer.observe(document.querySelector("[data-source-name]"),{childList:true,characterData:true,subtree:true});
      document.querySelector('[data-action="save-a"]').click();
      await new Promise(resolve=>setTimeout(resolve,80));observer.disconnect();
      return count;
    });
    assert.equal(repeats,0,"saving an already available slot does not rerender unrelated material fields");
    await page.click('[data-action="bypass"]');
    await page.waitForFunction(()=>e.getState().applied.mix.bypass);
    await page.click('[data-action="bypass"]');
    await page.waitForFunction(()=>!e.getState().applied.mix.bypass);
    assert.equal((await applied()).mix.wet,.375);
    await field("[data-wet]",61);
    await page.waitForFunction(()=>Math.abs(e.getState().applied.mix.wet-.61)<1e-9);
    await page.click('[data-action="recall-a"]');
    await page.waitForFunction(()=>Math.abs(e.getState().applied.mix.wet-.375)<1e-9);
    if(await page.$eval("[data-source-params]",el=>el.open))await page.click("[data-source-params] > summary");
    for(const [width,height] of [[320,700],[390,844],[844,390],[1280,800]]){
      await page.setViewport({width,height});
      const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,
        graph:document.querySelector("[data-ir-wave] [data-detail]").getBoundingClientRect().width}));
      assert.ok(layout.scroll<=layout.width+1&&layout.graph>0,JSON.stringify(layout));
    }
    await page.click('[data-action="stop"]');
    await page.waitForFunction(()=>!e.getState().transport.running&&e.getState().transport.position.frame===0);
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
