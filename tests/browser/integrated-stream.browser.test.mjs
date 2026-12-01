import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("T3 sparse AudioWorklet uses actual PCM, independent age and bounded fault behavior",async()=>{
  const port=18796,server=spawn(process.env.PYTHON_BIN||"python3",["-m","http.server",String(port),"--bind","127.0.0.1"],{stdio:"ignore"});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--mute-audio","--autoplay-policy=no-user-gesture-required"]});
    const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
    let ready=false;for(let i=0;i<30&&!ready;i++){try{ready=(await page.goto("http://127.0.0.1:"+port+"/tests/browser/blank.html"))?.ok();}catch{}if(!ready)await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready);
    const result=await page.evaluate(async()=>{
      const {createIntegratedStreamNode}=await import("/src/integrated-stream-node.mjs");
      const {renderIntegratedContinuous}=await import("/src/integrated-continuous.mjs");
      const {createPreviewOutputProtection}=await import("/src/output-protection.mjs");
      const {createPCMSpectrum}=await import("/shared/atf/pcm-spectrum.mjs");
      const sr=48000,n=8192,latency=512;
      const ir={sampleRate:sr,origin:0,channels:[Float32Array.from({length:4096},(_,i)=>.2*Math.sin(2*Math.PI*750*i/sr)),Float32Array.from({length:4096},(_,i)=>.18*Math.sin(2*Math.PI*1125*i/sr+.3))]};
      const rms=a=>Math.sqrt(a.reduce((s,v)=>s+v*v,0)/a.length);
      const makeInput=(ctx,channels)=>{
        const b=ctx.createBuffer(channels.length,channels[0].length,sr);channels.forEach((c,i)=>b.copyToChannel(c,i));
        const source=ctx.createBufferSource();source.buffer=b;return source;
      };
      const set=(node,key,value,frame)=>node.parameters.get(key).setValueAtTime(value,frame/sr);
      const input=[new Float32Array(n),new Float32Array(n)];
      input[0][0]=.5;input[1][0]=-.25;input[0][1536]=.3;input[1][1536]=.4;input[0][3072]=1;
      const gated=input.map(c=>c.slice());gated[0][3072]=0;
      const rates=[{at:0,rate:1},{at:1024,rate:0},{at:4096,rate:-.5},{at:6144,rate:1}];
      let age=0,rate=1,idx=0;
      const clock=Float64Array.from({length:n},(_,i)=>{if(rates[idx]?.at===i)rate=rates[idx++].rate;const a=age;age+=rate;return a;});
      const expected=renderIntegratedContinuous({sampleRate:sr,origin:0,channels:gated},ir,clock);
      const ctx=new OfflineAudioContext(2,n,sr),node=await createIntegratedStreamNode(ctx,ir,{inputChannels:2,maxEvents:2});
      const faults=[];node.port.onmessage=({data})=>{if(data.type==="fault")faults.push(data);};
      set(node,"running",1,0);for(const v of rates)set(node,"rate",v.rate,v.at);set(node,"excitation",0,2048);
      const source=makeInput(ctx,input);source.connect(node);node.connect(ctx.destination);source.start();
      const rendered=await ctx.startRendering();
      let error=0,leading=0;
      for(let ch=0;ch<2;ch++){
        const y=rendered.getChannelData(ch),ref=expected.channels[ch];
        for(let i=0;i<latency;i++)leading=Math.max(leading,Math.abs(y[i]));
        for(let i=latency;i<n;i++)error=Math.max(error,Math.abs(y[i]-ref[i-latency]));
      }
      // A second context exercises an atomic over-budget rejection. The
      // worklet reports the fault and does not resume with silently lost q.
      const limited=new OfflineAudioContext(2,n,sr),bad=await createIntegratedStreamNode(limited,ir,{inputChannels:2,maxEvents:1});
      const fault=new Promise(resolve=>bad.port.onmessage=({data})=>{if(data.type==="fault")resolve(data);});
      set(bad,"running",1,0);set(bad,"rate",0,1024);
      const overflow=makeInput(limited,input);overflow.connect(bad);bad.connect(limited.destination);overflow.start();
      const stopped=await limited.startRendering();
      const rejected=await Promise.race([fault,new Promise((_,reject)=>setTimeout(()=>reject(Error("missing T3 fault receipt")),3000))]);
      const silence=Array.from({length:2},(_,i)=>rms(stopped.getChannelData(i).subarray(1536)));
      const admittedEnergy=rms(stopped.getChannelData(0).subarray(700,1400));
      // Real AudioContext, actual incoming impulse and live hold; verify
      // audible protected output and carrier without making a physical
      // device or a deadline guarantee from OfflineAudioContext results.
      const live=new AudioContext({sampleRate:sr});let liveNode,protection;
      try{
        await live.resume();
        liveNode=await createIntegratedStreamNode(live,ir,{inputChannels:2,maxEvents:1});
        const state=()=>new Promise((resolve,reject)=>{
          const id=Math.random().toString(36);const timer=setTimeout(()=>{liveNode.port.removeEventListener("message",handler);reject(Error("missing T3 state"));},3000);
          function handler({data}){if(data.type==="state"&&data.id===id){clearTimeout(timer);liveNode.port.removeEventListener("message",handler);resolve(data);}}
          liveNode.port.addEventListener("message",handler);liveNode.port.start();liveNode.port.postMessage({type:"state",id});
        });
        const split=live.createChannelSplitter(2),taps=[live.createAnalyser(),live.createAnalyser()];
        protection=createPreviewOutputProtection(live);
        liveNode.connect(protection.input);protection.output.connect(split);
        const mute=live.createGain();mute.gain.value=0;
        taps.forEach((a,i)=>{a.fftSize=2048;split.connect(a,i);a.connect(mute);});mute.connect(live.destination);
        const start=Math.ceil((live.currentTime+.2)*sr/128)*128;
        set(liveNode,"running",1,start);set(liveNode,"rate",0,start+1024);set(liveNode,"excitation",0,start+2048);
        const q=[Float32Array.of(.6),Float32Array.of(.5)];
        const impulse=makeInput(live,q);impulse.connect(liveNode);impulse.start(start/sr);
        const until=performance.now()+5000;while(live.currentTime<(start+10000)/sr&&performance.now()<until)await new Promise(r=>setTimeout(r,30));
        const observed=await state();
        const measured=taps.map(a=>{
          const x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);
          const m=createPCMSpectrum({sampleRate:sr}).measure({channels:[x],centerFrame:1024});
          let best=1;for(let k=2;k<m.db.length;k++)if(m.db[k]>m.db[best])best=k;
          return {rms:rms(x),peak:Math.max(...x.map(Math.abs)),hz:best*m.binHz};
        });
        liveNode.parameters.get("running").setValueAtTime(0,live.currentTime);
        await new Promise(r=>setTimeout(r,100));const paused=await state();
        await new Promise(r=>setTimeout(r,80));const still=await state();
        const zero=taps.map(a=>{const x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);return rms(x);});
        return {error,leading,faults,rejected,silence,admittedEnergy,live:{observed,measured,paused,still,zero}};
      }finally{liveNode?.disconnect();protection?.dispose();await live.close();}
    });
    assert.ok(result.error<2e-6&&result.leading===0,JSON.stringify(result));
    assert.equal(result.faults.length,0);
    assert.match(result.rejected.fault,/event budget/);
    assert.equal(result.rejected.stream.retainedEvents,1);assert.equal(result.rejected.stream.receivedFrames,1536);
    assert.ok(result.admittedEnergy>.001&&result.silence.every(v=>v===0),JSON.stringify(result));
    const live=result.live;assert.equal(live.observed.fault,null);assert.equal(live.observed.stream.retainedEvents,1);
    assert.ok(live.observed.stream.receivedFrames>=8192&&live.observed.age===1024,JSON.stringify(live.observed));
    assert.ok(live.measured.every((v,i)=>v.rms>.01&&v.peak<=.901&&Math.abs(v.hz-[750,1125][i])<35),JSON.stringify(live.measured));
    assert.equal(live.paused.running,false);assert.equal(live.paused.stream.receivedFrames,live.still.stream.receivedFrames);
    assert.ok(live.zero.every(v=>v<.002),JSON.stringify(live.zero));
    assert.deepEqual(errors,[]);
  }finally{await cleanupTestProcesses(browser,[server]);}
});
