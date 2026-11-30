import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";
import {wetPanTarget} from "./wet-pan-target.mjs";

test("three-minute stereo MP3 remains seekable across progressive modes",async()=>{
  const port=18767;
  const server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];
    await page.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
    page.on("pageerror",error=>errors.push(error.message));
    const pauseAudition=async({expectRunning=true}={})=>{
      await page.waitForFunction(()=>!document.querySelector("#pause").disabled&&
        !document.querySelector("#wet-seek").disabled,{timeout:30000});
      const running=await page.$eval("#transport-state",element=>element.dataset.running==="true");
      if(expectRunning)assert.equal(running,true,"expected the waveform/axis action to start playback");
      if(!running)return;
      await page.click("#pause");
      await page.waitForFunction(()=>document.querySelector("#transport-state").dataset.running==="false"&&
        !document.querySelector("#pause").disabled&&!document.querySelector("#wet-seek").disabled,{timeout:30000});
    };
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.ok(ready,"test HTTP server unavailable");
    await page.click("#detail-toggle");
    await page.click("#prepare");
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("準備済み"),{timeout:30000})
      .catch(async error=>{throw Error(`${error.message}; status=${await page.$eval("#status",e=>e.textContent)}; errors=${JSON.stringify(errors)}`);});
    const beforeImport=await page.evaluate(()=>({
      fileButtonStyle:(()=>{const style=getComputedStyle(document.querySelector("#source-file"),"::file-selector-button");
        return {backgroundColor:style.backgroundColor,color:style.color,cursor:style.cursor};})(),
      fileInputDisabled:document.querySelector("#source-file").disabled,
      fileOptionDisabled:document.querySelector('#source option[value="file"]').disabled,
      fileOptionText:document.querySelector('#source option[value="file"]').textContent,
      fileInputLabel:document.querySelector("#source-file").labels[0].textContent
    }));
    assert.equal(beforeImport.fileInputDisabled,false,JSON.stringify(beforeImport));
    assert.deepEqual(beforeImport.fileButtonStyle,{backgroundColor:"rgb(23, 104, 163)",color:"rgb(255, 255, 255)",cursor:"pointer"},JSON.stringify(beforeImport));
    assert.equal(beforeImport.fileOptionDisabled,false,JSON.stringify(beforeImport));
    assert.match(beforeImport.fileOptionText,/音声ファイルを選ぶ/);
    assert.match(beforeImport.fileInputLabel,/ファイルを選ぶ/);
    await page.evaluate(()=>{
      const input=document.querySelector("#source-file");
      input.click=()=>{window.__sourcePickerOpened=true;};
    });
    await page.select("#source","file");
    assert.equal(await page.evaluate(()=>window.__sourcePickerOpened),true);
    await page.evaluate(()=>document.querySelector("#source-file").dispatchEvent(new Event("cancel")));
    assert.equal(await page.$eval("#source",element=>element.value),"impulse");
    await page.click('[data-mode="reverse"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="reverse"]').getAttribute("aria-pressed")==="true");
    await page.evaluate(async()=>{
      const response=await fetch("/tests/fixtures/three-minute-stereo-44k.mp3");
      if(!response.ok)throw Error("synthetic MP3 fixture unavailable");
      const data=new DataTransfer();
      data.items.add(new File([await response.blob()],"three-minute-stereo-44k.mp3",{type:"audio/mpeg"}));
      const input=document.querySelector("#source-file");
      input.files=data.files;input.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction(()=>document.querySelector("#source").value==="file"||
      document.querySelector("#status").textContent.includes("読み込めません"),{timeout:30000});
    const importState=await page.evaluate(()=>({
      source:document.querySelector("#source").value,status:document.querySelector("#status").textContent
    }));
    assert.equal(importState.source,"file",JSON.stringify(importState));
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("準備済み"),{timeout:30000});
    const loaded=await page.evaluate(()=>({
      seekMax:Number(document.querySelector("#seek").max),
      waveMax:Number(document.querySelector("#wave-detail").getAttribute("aria-valuemax")),
      sourceMax:Number(document.querySelector("#source-seek").max),
      reverseDisabled:document.querySelector('[data-mode="reverse"]').disabled,
      normalDisabled:document.querySelector('[data-mode="normal"]').disabled,
      irWindowDisabled:document.querySelector('[data-mode="ir-window"]').disabled,
      reverseSelected:document.querySelector('[data-mode="reverse"]').getAttribute("aria-pressed")==="true",
      sourceFileOptionDisabled:document.querySelector('#source option[value="file"]').disabled,
      sourceFileOptionText:document.querySelector('#source option[value="file"]').textContent,
      duration:document.querySelector("#source-wave-note").textContent,
      status:document.querySelector("#status").textContent
    }));
    assert.ok(loaded.seekMax>7_800_000,JSON.stringify(loaded));
    assert.equal(loaded.waveMax,loaded.sourceMax,JSON.stringify(loaded));
    assert.ok(loaded.seekMax>loaded.sourceMax+1,JSON.stringify(loaded));
    assert.equal(loaded.reverseDisabled,false,JSON.stringify(loaded));
    assert.equal(loaded.normalDisabled,false,JSON.stringify(loaded));
    assert.equal(loaded.irWindowDisabled,false,JSON.stringify(loaded));
    assert.equal(loaded.sourceFileOptionDisabled,false,JSON.stringify(loaded));
    assert.equal(loaded.sourceFileOptionText,"読み込み済み音声",JSON.stringify(loaded));
    assert.equal(loaded.reverseSelected,true,JSON.stringify(loaded));
    assert.ok(loaded.status.includes("Reverse"),JSON.stringify(loaded));

    await page.click('[data-mode="ir-window"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="ir-window"]').getAttribute("aria-pressed")==="true");
    await page.$eval("#ir-window-start",element=>{
      element.value="20";element.dispatchEvent(new Event("change"));
    });
    await new Promise(resolve=>setTimeout(resolve,1500));
    const windowState=await page.evaluate(()=>({range:document.querySelector("#window-range").textContent,
      status:document.querySelector("#status").textContent}));
    assert.ok(windowState.range.includes("20.000"),JSON.stringify(windowState));

    await page.click('[data-mode="normal"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed")==="true");
    assert.equal(await page.$eval("#wet-wave-panel",element=>element.hidden),true);
    assert.equal(await page.$eval('[data-mode="wet-buffer"]',button=>button.disabled),false);
    await page.click('[data-mode="wet-buffer"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="wet-buffer"]').getAttribute("aria-pressed")==="true",
      {timeout:30000}).catch(async error=>{throw Error(`${error.message}; status=${await page.$eval("#status",e=>e.textContent)}`);});
    assert.equal(await page.$eval("#wet-wave-panel",element=>element.hidden),false);
    assert.equal(await page.$eval("#wet-calibration",element=>element.disabled),true);
    assert.equal(await page.$eval("#wet-loop-style",element=>element.disabled),false,
      "progressive Wet loop modes remain user-configurable");
    const scrubHelp=await page.$eval("#scrub-axes > p.note",element=>element.textContent);
    assert.match(scrubHelp,/長尺でもSource\/Wetの往復モードを利用できます/);
    assert.match(scrubHelp,/長尺Wetの局所RMS補正は未対応です/);
    const axisBounds=await page.evaluate(()=>({sourceMax:Number(document.querySelector("#source-seek").max),
      wetMax:Number(document.querySelector("#wet-seek").max)}));
    assert.ok(axisBounds.wetMax>axisBounds.sourceMax,JSON.stringify(axisBounds));
    const wetTailRange={start:180.5,end:181.2};
    await page.$eval("#wet-range-end",(element,value)=>{element.value=String(value);element.dispatchEvent(new Event("change"));},wetTailRange.end);
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await page.$eval("#wet-range-start",(element,value)=>{element.value=String(value);element.dispatchEvent(new Event("change"));},wetTailRange.start);
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await page.click("#prepare");
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true",{timeout:30000});
    const retainedWetTailRange=await page.evaluate(()=>({
      start:Number(document.querySelector("#wet-range-start").value),
      end:Number(document.querySelector("#wet-range-end").value),
      max:Number(document.querySelector("#wet-range-end").max)
    }));
    assert.ok(retainedWetTailRange.start>180&&retainedWetTailRange.start<retainedWetTailRange.end,
      JSON.stringify(retainedWetTailRange));
    assert.ok(retainedWetTailRange.end<=retainedWetTailRange.max,JSON.stringify(retainedWetTailRange));
    await page.$eval("#source-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("change"));},
      Math.round(150*44100));
    await page.waitForFunction(()=>document.querySelector("#source-position").textContent.includes("150."),{timeout:30000});
    await page.$eval("#wet-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},Math.round(176*44100));
    await page.waitForFunction(()=>document.querySelector("#wet-position").textContent.includes("176."),{timeout:30000});
    await page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:30000});
    await page.click("#play");
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="再生要求を受理"||
      document.querySelector("#status").textContent.startsWith("再生エラー"),{timeout:30000}).catch(async error=>{
      throw Error(`${error.message}; state=${JSON.stringify(await page.evaluate(()=>({
        status:document.querySelector("#status").textContent,playDisabled:document.querySelector("#play").disabled,
        source:document.querySelector("#source-position").textContent,wet:document.querySelector("#wet-position").textContent,
        sourceFrame:document.querySelector("#source-seek").value,wetFrame:document.querySelector("#wet-seek").value
      })))}; errors=${JSON.stringify(errors.slice(-5))}`);
    });
    await new Promise(resolve=>setTimeout(resolve,1800));
    const beforeReverse=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value),status:document.querySelector("#status").textContent}));
    assert.ok(beforeReverse.source>Math.round(150*44100),JSON.stringify(beforeReverse));
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    await page.$eval("#wet-speed",element=>{element.value="-1";element.dispatchEvent(new Event("change"));});
    await new Promise(resolve=>setTimeout(resolve,1500));
    const afterReverse=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value),status:document.querySelector("#status").textContent}));
    assert.ok(afterReverse.source>beforeReverse.source,JSON.stringify({beforeReverse,afterReverse}));
    assert.ok(afterReverse.wet<beforeReverse.wet,JSON.stringify({beforeReverse,afterReverse}));
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    await page.$eval("#wet-speed",element=>{element.value="0";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    await new Promise(resolve=>setTimeout(resolve,400));
    const freezeAnchor=await page.$eval("#wet-seek",element=>Number(element.value));
    await new Promise(resolve=>setTimeout(resolve,600));
    const frozen=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value),speed:document.querySelector("#wet-speed").value,
      status:document.querySelector("#status").textContent}));
    assert.ok(frozen.source>afterReverse.source,JSON.stringify({afterReverse,frozen}));
    assert.equal(frozen.wet,freezeAnchor,JSON.stringify({freezeAnchor,frozen}));
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    await page.$eval("#wet-speed",element=>{element.value="1";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#wet-speed").disabled,{timeout:30000});
    await pauseAudition();
    // A waveform gesture starts audition. Freeze the other axis so this
    // independent-axis assertion measures the gesture, not normal playback.
    await page.$eval("#source-speed",element=>{element.value="0";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#source-speed").disabled,{timeout:30000});
    const tailStart=Math.round(180.2*44100);
    await page.waitForFunction(()=>!document.querySelector("#source-seek").disabled&&
      !document.querySelector("#wet-seek").disabled,{timeout:30000});
    const wetWaveBounds=await page.evaluate(()=>({hidden:document.querySelector("#wet-wave-panel").hidden,
      max:Number(document.querySelector("#wet-wave-detail").getAttribute("aria-valuemax")),
      sourceMax:Number(document.querySelector("#source-seek").max),
      wetMax:Number(document.querySelector("#wet-seek").max)}));
    assert.equal(wetWaveBounds.hidden,false,JSON.stringify(wetWaveBounds));
    assert.ok(wetWaveBounds.max>wetWaveBounds.sourceMax&&wetWaveBounds.max===wetWaveBounds.wetMax,
      JSON.stringify(wetWaveBounds));
    const sourceBeforeWaveSeek=Number(await page.$eval("#source-seek",element=>element.value));
    await page.focus("#wet-wave-detail");await page.keyboard.press("End");
    const wetEnd=Number(await page.$eval("#wet-seek",element=>element.max));
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)===frame,
      {timeout:30000},wetEnd);
    assert.equal(Number(await page.$eval("#source-seek",element=>element.value)),sourceBeforeWaveSeek);
    await page.$eval("#source-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("change"));},
      Math.round(179.6*44100));
    await page.waitForFunction(()=>Number(document.querySelector("#source-seek").value)>Math.round(179.5*44100),
      {timeout:30000});
    await page.waitForFunction(()=>!document.querySelector("#wet-seek").disabled,{timeout:30000});
    await page.$eval("#wet-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},tailStart);
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)===frame,
      {timeout:30000},tailStart).catch(async()=>{throw Error(JSON.stringify(await page.evaluate(()=>({wet:Number(document.querySelector("#wet-seek").value),
        max:Number(document.querySelector("#wet-seek").max),position:document.querySelector("#wet-position").textContent,
        status:document.querySelector("#status").textContent}))));});
    const wetCanvas=await page.$("#wet-wave-detail");await wetCanvas.evaluate(element=>element.scrollIntoView({block:"center"}));
    const {x:dragFrom,y:dragY}=await wetPanTarget(page,{preferred:.5,min:.2,max:.85});
    const sourceBeforeWaveDrag=Number(await page.$eval("#source-seek",element=>element.value));
    await page.mouse.move(dragFrom,dragY);await page.mouse.down();
    assert.equal(await page.$eval("#wet-wave-detail-wrap",el=>el.dataset.interaction),"pan");
    await page.mouse.move(dragFrom-16,dragY,{steps:3});await page.mouse.up();
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)>frame,
      {timeout:30000},tailStart);
    assert.equal(Number(await page.$eval("#source-seek",element=>element.value)),sourceBeforeWaveDrag);
    const narrow=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));
    assert.ok(narrow.scrollWidth<=narrow.width,JSON.stringify(narrow));
    await pauseAudition();
    await page.$eval("#wet-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},tailStart);
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)===frame,
      {timeout:30000},tailStart).catch(async error=>{throw Error(`${error.message}; state=${JSON.stringify(await page.evaluate(()=>({
        status:document.querySelector("#status").textContent,
        pauseDisabled:document.querySelector("#pause").disabled,
        wetSeekDisabled:document.querySelector("#wet-seek").disabled,
        wetSeek:Number(document.querySelector("#wet-seek").value),
        wetPosition:document.querySelector("#wet-position").textContent,
        sourceSpeed:document.querySelector("#source-speed").value,
        wetSpeed:document.querySelector("#wet-speed").value
      })))}; errors=${JSON.stringify(errors.slice(-5))}`);});
    const mobileWetCanvas=await page.$("#wet-wave-detail");
    await mobileWetCanvas.evaluate(element=>element.scrollIntoView({block:"center"}));
    const touch=await wetPanTarget(page,{preferred:.75,min:.58,max:.93});
    const wetBeforeTouch=Number(await page.$eval("#wet-seek",element=>element.value));
    await page.touchscreen.tap(touch.x,touch.y);
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)>frame,
      {timeout:30000},wetBeforeTouch);
    assert.equal(Number(await page.$eval("#source-seek",element=>element.value)),sourceBeforeWaveDrag);
    await page.$eval("#source-speed",element=>{element.value="1";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#source-speed").disabled,{timeout:30000});
    await pauseAudition({expectRunning:false});
    await page.$eval("#wet-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},tailStart);
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)===frame,
      {timeout:30000},tailStart);
    for(let i=0;i<4;i++)await page.click("#wet-wave-zoom-out");
    await page.waitForFunction(()=>Number(document.querySelector("#wet-wave-detail").dataset.spanFrames)>2_097_152,
      {timeout:30000});
    await page.waitForFunction(()=>Number(document.querySelector("#wet-wave-detail").dataset.overviewBinsReady)===512,
      {timeout:120000});
    assert.match(await page.$eval("#wet-wave-note",element=>element.textContent),/全体波形 512\/512/);
    assert.equal(await page.$eval("#wet-repeat",element=>element.checked),false);
    await page.$eval("#wet-range-start",element=>{element.value="140";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await page.$eval("#wet-range-end",element=>{element.value="150";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    const beyondLoop=await wetPanTarget(page,{preferred:.95,min:.6,max:.95});
    await page.touchscreen.tap(beyondLoop.x,beyondLoop.y);
    await page.waitForFunction(boundary=>Number(document.querySelector("#wet-seek").value)>boundary,
      {timeout:30000},Math.round(150*44100));
    await page.$eval("#wet-range-end",(element,value)=>{element.value=String(value);element.dispatchEvent(new Event("change"));},wetTailRange.end);
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    await page.$eval("#wet-range-start",(element,value)=>{element.value=String(value);element.dispatchEvent(new Event("change"));},wetTailRange.start);
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="wet の反復区間を適用");
    // Hold Source at its final frame before the test Play. This isolates the
    // contract under test: Wet must remain independently playable after Source
    // has ended, regardless of timing variation earlier in the long fixture.
    await page.$eval("#source-speed",element=>{element.value="0";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#source-speed").disabled&&
      Number(document.querySelector("#source-speed").value)===0,{timeout:30000});
    await page.$eval("#source-seek",(element,max)=>{element.value=String(max-1);element.dispatchEvent(new Event("change"));},
      axisBounds.sourceMax);
    await page.waitForFunction(max=>Number(document.querySelector("#source-seek").value)>=max-5000,
      {timeout:30000},axisBounds.sourceMax);
    const tailPlaybackStart=Math.round(176*44100);
    await page.$eval("#wet-seek",(element,frame)=>{element.value=String(frame);element.dispatchEvent(new Event("input"));
      element.dispatchEvent(new Event("change"));},tailPlaybackStart);
    await page.waitForFunction(frame=>Number(document.querySelector("#wet-seek").value)===frame,
      {timeout:30000},tailPlaybackStart);
    await page.waitForFunction(()=>!document.querySelector("#play").disabled,{timeout:30000}).catch(async error=>{
      throw Error(`${error.message}; state=${JSON.stringify(await page.evaluate(()=>(
        {status:document.querySelector("#status").textContent,playDisabled:document.querySelector("#play").disabled,
          source:Number(document.querySelector("#source-seek").value),wet:Number(document.querySelector("#wet-seek").value),
          wetMax:Number(document.querySelector("#wet-seek").max)})))}; errors=${JSON.stringify(errors.slice(-5))}`);
    });
    await page.click("#play");
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="再生要求を受理"||
      document.querySelector("#status").textContent.startsWith("再生エラー"),{timeout:30000});
    await page.waitForFunction(frame=>Number(document.querySelector("#source-seek").value)>=frame-5000,
      {timeout:5000},axisBounds.sourceMax);
    await new Promise(resolve=>setTimeout(resolve,350));
    const tailPlayback=await page.evaluate(()=>({source:Number(document.querySelector("#source-seek").value),
      wet:Number(document.querySelector("#wet-seek").value),wetMax:Number(document.querySelector("#wet-seek").max),
      status:document.querySelector("#status").textContent}));
    assert.ok(tailPlayback.source>=axisBounds.sourceMax-5000,JSON.stringify({axisBounds,tailPlayback}));
    assert.ok(tailPlayback.wet>tailPlaybackStart+10_000&&tailPlayback.wet<tailPlayback.wetMax,
      JSON.stringify({axisBounds,tailPlaybackStart,tailPlayback}));
    await page.click("#stop");
    await page.waitForFunction(()=>Number(document.querySelector("#source-seek").value)===0,{timeout:10000});
    await page.$eval("#source-speed",element=>{element.value="1";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>!document.querySelector("#source-speed").disabled&&
      Number(document.querySelector("#source-speed").value)===1,{timeout:30000});

    await page.click('[data-mode="normal"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed")==="true");
    await page.$eval("#seek",(element,frame)=>{
      element.value=String(frame);element.dispatchEvent(new Event("input"));element.dispatchEvent(new Event("change"));
    },Math.round(176*44100));
    await page.waitForFunction(()=>Number(document.querySelector("#seek").value)>7_700_000);
    await page.waitForFunction(()=>!document.querySelector("#play").disabled);
    await page.click("#play");
    await new Promise(resolve=>setTimeout(resolve,2500));
    const playback=await page.evaluate(()=>({status:document.querySelector("#status").textContent,
      renderedFrames:document.querySelector("#status").dataset.renderedFrames,
      seek:document.querySelector("#seek").value}));
    assert.ok(Number(playback.renderedFrames)>256,JSON.stringify(playback));
    await page.click("#stop");
    await page.waitForFunction(()=>Number(document.querySelector("#seek").value)===0);
    await page.$eval("#predelay",element=>{element.value="-10";element.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("準備済み:")&&
      document.querySelector("#status").textContent.includes("長尺逐次再生"),{timeout:30000});
    assert.equal(await page.$eval('[data-mode="normal"]',button=>button.getAttribute("aria-pressed")),"true");
    assert.equal(await page.$eval('[data-mode="dry"]',button=>button.getAttribute("aria-pressed")),"false");
    assert.match(await page.$eval("#time",element=>element.textContent),/^-0\.010 s$/);
    await page.click("#play");
    await new Promise(resolve=>setTimeout(resolve,1200));
    const negativePlayback=await page.evaluate(()=>({
      renderedFrames:Number(document.querySelector("#status").dataset.renderedFrames),
      time:document.querySelector("#time").textContent,
      normal:document.querySelector('[data-mode="normal"]').getAttribute("aria-pressed"),
      status:document.querySelector("#status").textContent
    }));
    assert.ok(negativePlayback.renderedFrames>256,JSON.stringify(negativePlayback));
    assert.equal(negativePlayback.normal,"true",JSON.stringify(negativePlayback));
    assert.doesNotMatch(negativePlayback.status,/負Predelay.*Dryへ切替/);
    await page.click("#stop");
    await page.waitForFunction(()=>document.querySelector("#time").textContent==="-0.010 s",{timeout:10000});
    await page.click('[data-mode="ir-spectral"]');
    await page.waitForFunction(()=>document.querySelector("#status").dataset.prepared==="true"&&
      document.querySelector('[data-mode="ir-spectral"]').getAttribute("aria-pressed")==="true",{timeout:30000});
    assert.equal(await page.$eval('[data-mode="dry"]',button=>button.getAttribute("aria-pressed")),"false");
    await page.click('[data-mode="wet-buffer"]');
    await page.waitForFunction(()=>document.querySelector('[data-mode="wet-buffer"]').getAttribute("aria-pressed")==="true",
      {timeout:30000});
    assert.equal(await page.$eval("#time",element=>element.textContent),"-0.010 s");
    const signedAxes=await page.evaluate(()=>({sourceMax:Number(document.querySelector("#source-seek").max),
      wetMax:Number(document.querySelector("#wet-seek").max)}));
    assert.equal(signedAxes.sourceMax,signedAxes.wetMax,JSON.stringify(signedAxes));
    await page.click("#play");
    await new Promise(resolve=>setTimeout(resolve,1200));
    assert.ok(Number(await page.$eval("#status",element=>element.dataset.renderedFrames))>128);
    await page.click("#stop");
    await page.waitForFunction(()=>document.querySelector("#time").textContent==="-0.010 s",{timeout:10000});
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
