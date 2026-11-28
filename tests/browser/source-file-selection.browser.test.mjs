import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
import {cleanupTestProcesses} from "../../shared/atf/test-process-cleanup.mjs";

test("source file mode is selectable and cancel returns to the prior source",async()=>{
  const port=18769;
  const server=spawn(process.env.PYTHON_BIN||"python",["-m","http.server",String(port),"--bind","127.0.0.1"],
    {stdio:"ignore",windowsHide:true});
  let browser;
  try{
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage"]});
    const page=await browser.newPage(),errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    let ready=false;
    for(let i=0;i<30&&!ready;i++){
      try{ready=(await page.goto(`http://127.0.0.1:${port}/app/`))?.ok();}catch{}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(ready,"test HTTP server unavailable");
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
    assert.deepEqual(errors,[]);
  }finally{
    await cleanupTestProcesses(browser,[server],"source-file-selection test server");
  }
});
