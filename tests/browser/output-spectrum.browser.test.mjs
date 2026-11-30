import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("output spectrum follows the audible dry signal on a narrow viewport",async()=>{
  const port=18791,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.select("#source","sine");
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
      !document.querySelector("#play").disabled,{timeout:30000});
    await page.click("#bypass");
    await page.waitForFunction(()=>document.querySelector("#bypass").getAttribute("aria-pressed")==="true"&&!document.querySelector("#play").disabled);
    const view=await page.evaluate(()=>({width:document.querySelector("#output-spectrum").clientWidth,
      label:document.querySelector("#output-spectrum").getAttribute("aria-label"),
      scrollWidth:document.documentElement.scrollWidth,innerWidth}));
    assert.ok(view.width>250,JSON.stringify(view));assert.ok(view.label.includes("安全段後"),JSON.stringify(view));
    assert.ok(view.scrollWidth<=view.innerWidth+1,JSON.stringify(view));
    await page.click("#play");
    await page.waitForFunction(()=>/最大成分 \d+ Hz/.test(document.querySelector("#output-spectrum-summary").textContent),{timeout:10000});
    const peak=await page.$eval("#output-spectrum-summary",element=>element.textContent);
    const hz=Number(peak.match(/最大成分 (\d+) Hz/)?.[1]);
    assert.ok(hz>=400&&hz<=480,{peak,hz});
    await page.click("#pause");
    await page.waitForFunction(()=>document.querySelector("#output-spectrum-summary").textContent.startsWith("停止 ·"));
    await page.$eval("#frequency",element=>{element.value="10000";element.dispatchEvent(new Event("change",{bubbles:true}));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("準備済み:"),{timeout:30000});
    await page.click("#play");
    await page.waitForFunction(()=>/最大成分 \d+\.\d+ kHz/.test(document.querySelector("#output-spectrum-summary").textContent),{timeout:10000});
    const highPeak=await page.$eval("#output-spectrum-summary",element=>element.textContent);
    const khz=Number(highPeak.match(/最大成分 (\d+\.\d+) kHz/)?.[1]);
    assert.ok(khz>=9.5&&khz<=10.5,{highPeak,khz});
    const highCurve=await page.$eval("#output-spectrum",canvas=>{
      const ctx=canvas.getContext("2d"),pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const scale=canvas.width/canvas.clientWidth,left=36,right=canvas.clientWidth-8;
      const x=(left+Math.log10(10000/20)/Math.log10(20000/20)*(right-left))*scale;
      const yLimit=(canvas.clientHeight-24-4)*scale;let hits=0;
      for(let px=Math.max(0,Math.floor(x-6*scale));px<Math.min(canvas.width,Math.ceil(x+6*scale));px++)
        for(let py=0;py<yLimit;py++){
          const offset=(py*canvas.width+px)*4;
          if(pixels[offset+1]>150&&pixels[offset+1]>pixels[offset]*1.5&&pixels[offset+2]>pixels[offset])hits++;
        }
      return hits;
    });
    assert.ok(highCurve>2,"10 kHz peak must appear above the spectrum floor");
    await page.click("#pause");
    await page.waitForFunction(()=>document.querySelector("#output-spectrum-summary").textContent.startsWith("停止 ·"));
    await page.evaluate(()=>{
      const sampleRate=48000,frames=sampleRate,dataBytes=frames*4,buffer=new ArrayBuffer(44+dataBytes),view=new DataView(buffer);
      const write=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
      write(0,"RIFF");view.setUint32(4,36+dataBytes,true);write(8,"WAVE");write(12,"fmt ");
      view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,2,true);
      view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*4,true);
      view.setUint16(32,4,true);view.setUint16(34,16,true);write(36,"data");view.setUint32(40,dataBytes,true);
      for(let i=0;i<frames;i++){
        const sample=Math.round(Math.sin(2*Math.PI*440*i/sampleRate)*12000);
        view.setInt16(44+i*4,sample,true);view.setInt16(46+i*4,-sample,true);
      }
      const file=new File([buffer],"opposed-stereo.wav",{type:"audio/wav"}),transfer=new DataTransfer();
      transfer.items.add(file);const input=document.querySelector("#source-file");input.files=transfer.files;
      input.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("比較音を更新中"),{timeout:10000});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
      !document.querySelector("#play").disabled,{timeout:30000});
    await page.click("#play");
    await page.waitForFunction(()=>/最大成分 4\d\d Hz/.test(document.querySelector("#output-spectrum-summary").textContent),{timeout:10000});
    const stereoPeak=await page.$eval("#output-spectrum-summary",element=>element.textContent);
    const stereoHz=Number(stereoPeak.match(/最大成分 (\d+) Hz/)?.[1]);
    assert.ok(stereoHz>=400&&stereoHz<=480,{stereoPeak,stereoHz});
    assert.match(stereoPeak,/\((L|R)\)/);
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
