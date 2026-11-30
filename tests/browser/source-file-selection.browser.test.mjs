import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("source file selection and timeline edits preserve usable scrub state",async()=>{
  const port=18769;
  const server=spawn(process.env.PYTHON_BIN||"python",["-m","http.server",String(port),"--bind","127.0.0.1"],
    {stdio:"ignore",windowsHide:true});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage"]});
    const page=await browser.newPage(),errors=[];
    const waitForUiIdle=()=>page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:5000});
    page.on("pageerror",error=>errors.push(error.message));
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.click("#detail-toggle");
    const before=await page.evaluate(()=>({
      selected:document.querySelector("#source").value,
      optionDisabled:document.querySelector('#source option[value="file"]').disabled,
      optionText:document.querySelector('#source option[value="file"]').textContent,
      inputDisabled:document.querySelector("#source-file").disabled
    }));
    assert.equal(before.selected,"impulse",JSON.stringify(before));
    assert.equal(before.optionDisabled,false,JSON.stringify(before));
    assert.match(before.optionText,/音声ファイルを選ぶ/,JSON.stringify(before));
    assert.equal(before.inputDisabled,false,JSON.stringify(before));
    await page.evaluate(()=>{
      document.querySelector("#source-file").click=()=>{window.__sourcePickerOpened=true;};
    });
    await page.select("#source","file");
    assert.equal(await page.evaluate(()=>window.__sourcePickerOpened),true);
    await page.evaluate(()=>document.querySelector("#source-file").dispatchEvent(new Event("cancel")));
    assert.equal(await page.$eval("#source",element=>element.value),"impulse");

    await page.click("#prepare");
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true",{timeout:30000});
    await waitForUiIdle();
    await page.click('[data-mode="wet-buffer"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="wet-buffer"]').getAttribute("aria-pressed")==="true",
      {timeout:30000});
    await waitForUiIdle();
    await page.$eval("#source-range-start",element=>{element.value="3";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="source の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#source-range-end",element=>{element.value="3.2";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="source の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#wet-range-start",element=>{element.value="3";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#wet-range-end",element=>{element.value="3.2";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#ir-length",element=>{element.value="0.1";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true",{timeout:30000})
      .catch(async error=>{throw Error(`${error.message}; status=${await page.$eval("#status",e=>e.textContent)}`);});
    const shortenedRange=await page.evaluate(()=>({
      start:Number(document.querySelector("#source-range-start").value),
      end:Number(document.querySelector("#source-range-end").value),
      max:Number(document.querySelector("#source-range-end").max)
    }));
    assert.ok(shortenedRange.start<shortenedRange.end,JSON.stringify(shortenedRange));
    assert.ok(shortenedRange.end<=shortenedRange.max,JSON.stringify(shortenedRange));

    await page.$eval("#ir-length",element=>{element.value="1.5";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true",{timeout:30000});
    await page.evaluate(async()=>{
      const sampleRate=48000,channels=2,frames=sampleRate*6,dataBytes=frames*channels*2;
      const wav=new Uint8Array(44+dataBytes),view=new DataView(wav.buffer);
      const ascii=(offset,value)=>[...value].forEach((char,index)=>view.setUint8(offset+index,char.charCodeAt(0)));
      ascii(0,"RIFF");view.setUint32(4,36+dataBytes,true);ascii(8,"WAVE");ascii(12,"fmt ");
      view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);
      view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*channels*2,true);
      view.setUint16(32,channels*2,true);view.setUint16(34,16,true);ascii(36,"data");view.setUint32(40,dataBytes,true);
      for(let frame=0;frame<frames;frame++)for(let channel=0;channel<channels;channel++){
        const value=Math.round(Math.sin(2*Math.PI*(220+channel*55)*frame/sampleRate)*12000);
        view.setInt16(44+(frame*channels+channel)*2,value,true);
      }
      const transfer=new DataTransfer();transfer.items.add(new File([wav],"six-second-stereo.wav",{type:"audio/wav"}));
      const input=document.querySelector("#source-file");input.files=transfer.files;input.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>document.querySelector("#source").value==="file"&&
      document.querySelector("#status").dataset.prepared==="true",{timeout:30000});
    await waitForUiIdle();
    assert.equal(await page.$eval("#status",element=>element.textContent.includes("長尺逐次再生")),false);
    await page.$eval("#wet-range-start",element=>{element.value="3";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#wet-range-end",element=>{element.value="3.2";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#wet-loop-style",element=>{element.value="pingpong";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#wet-repeat",element=>{element.checked=true;element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await waitForUiIdle();
    await page.$eval("#ir-length",element=>{element.value="12";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
      document.querySelector("#status").textContent.includes("長尺逐次再生"),{timeout:30000})
      .catch(async error=>{throw Error(`${error.message}; status=${await page.$eval("#status",e=>e.textContent)}`);});
    await waitForUiIdle();
    const progressiveLoop=await page.evaluate(()=>({
      style:document.querySelector("#wet-loop-style").value,
      repeat:document.querySelector("#wet-repeat").checked,
      status:document.querySelector("#status").textContent
    }));
    assert.equal(progressiveLoop.style,"pingpong",JSON.stringify(progressiveLoop));
    assert.equal(progressiveLoop.repeat,true,JSON.stringify(progressiveLoop));
    assert.equal(await page.$eval("#wet-loop-style",element=>element.disabled),false,
      "long audio should retain the user's loop mode control");
    await page.$eval("#wet-seek",element=>{
      element.value=String(Math.round(3.19*48000));element.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>document.querySelector("#wet-position").textContent==="3.190 s",
      {timeout:5000}).catch(async error=>{
        const state=await page.evaluate(()=>({position:document.querySelector("#wet-position").textContent,
          frame:document.querySelector("#wet-seek").value,rangeStart:document.querySelector("#wet-range-start").value,
          rangeEnd:document.querySelector("#wet-range-end").value,rangeApplied:document.querySelector("#wet-range-applied").textContent,
          status:document.querySelector("#status").textContent}));
        throw Error(`${error.message}; seek state=${JSON.stringify(state)}; page errors=${errors.join(" | ")}`);
      });
    await page.click("#play");
    const positions=[];
    for(let i=0;i<16;i++){
      await new Promise(resolve=>setTimeout(resolve,50));
      positions.push(await page.$eval("#wet-position",element=>Number.parseFloat(element.textContent)));
    }
    assert.ok(positions.some((value,index)=>index>0&&value<positions[index-1]-0.0001),
      `Wet position should reverse at the ping-pong turn: ${positions.join(",")}`);
    assert.deepEqual(errors,[]);
  }finally{
    await cleanupTestProcesses(browser,[server],"source-file-selection test server");
  }
});
