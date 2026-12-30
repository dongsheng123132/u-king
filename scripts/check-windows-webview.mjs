#!/usr/bin/env node
// Run on a disposable Windows test desktop with Node >=22. Do not point this
// at an existing browser. Only use the private WebView2 we launch below.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [mode, file, root, digest] = process.argv.slice(2);
assert.equal(process.platform, "win32");
assert.ok(["smoke","seed","verify","restart"].includes(mode));
assert.ok(path.isAbsolute(root) && path.isAbsolute(file));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
assert.equal(hash(fs.readFileSync(file)), digest.toLowerCase());
const envDir = path.join(root,"user");
const home = path.join(envDir,".uking");
const profile = path.join(root,"webview");
const marker = path.join(root,"test-only.json");
const key = "uking.chatpanel.demo-claude";
const seed = mode==="smoke" ? "" : JSON.stringify(Array.from({length:5000}, (_,i) => i%4 === 0
  ? {kind:"tool",id:String(i),name:"Write",input:{content:"文".repeat(3700)},output:"ok"+i,done:true}
  : i%4 === 1 ? {kind:"usage",inTok:i,outTok:i+1}
  : {kind:"text",role:i%2 ? "assistant":"user",text:"demo-"+i,unknown:i}));
const native = '{"type":"text","role":"assistant","content":"native original"}\n';
const nativePath = path.join(home,"chats","demo.jsonl");
const data = JSON.stringify({root,key,seed:hash(seed)});
if (mode==="seed" || mode==="smoke") {
  fs.mkdirSync(root);
  fs.writeFileSync(marker,data,{flag:"wx"});
  for(const dir of [profile,path.join(home,"chats"),path.join(root,"temp"),path.join(envDir,"AppData","Local"),path.join(envDir,"AppData","Roaming")]) {
    fs.mkdirSync(dir,{recursive:true});
  }
  if (mode==="seed") fs.writeFileSync(nativePath,native,{flag:"wx"});
}
assert.equal(fs.readFileSync(marker,"utf8"),data);
const read = f => fs.readFileSync(f,"utf8");
const waitFor = async (probe, name, ms=30000) => {
  const start = Date.now();
  do {
    const result = await probe();
    if(result) return result;
    await delay(120);
  } while(Date.now()-start<ms);
  throw Error("Timed out: "+name);
};
let child, socket;
async function launch() {
  const started = Date.now();
  const temp = path.join(root,"temp");
  const proc = spawn(file,["--allow-multi-instance"], {cwd:root,stdio:["ignore","ignore","inherit"],env:{
    ...process.env,HOME:envDir,USERPROFILE:envDir,UKING_TEST_HOME:home,TEMP:temp,TMP:temp,
    APPDATA:path.join(envDir,"AppData","Roaming"),LOCALAPPDATA:path.join(envDir,"AppData","Local"),
    UKING_DISABLE_AUTO_REPORT:"1", WEBVIEW2_USER_DATA_FOLDER:profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port=0 --disable-background-networking --host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost\"",
  }});
  child=proc;
  const ports = [profile,path.join(profile,"EBWebView")].map(d=>path.join(d,"DevToolsActivePort"));
  const timer=setInterval(()=>console.log("launch",mode,proc.pid,ports.map(p=>fs.existsSync(p)),fs.readdirSync(profile).slice(0,6)),12000);
  timer.unref();
  const page = await waitFor(async () => {
    assert.equal(proc.exitCode,null,"test process exited");
    const info = ports.find(p=>fs.existsSync(p) && fs.statSync(p).mtimeMs>=started);
    if(!info) return;
    const [port, browserPath] = read(info).trim().split(/\r?\n/);
    if(!/^\d+$/.test(port) || !browserPath) return;
    const get = async route => (await fetch("http://127.0.0.1:"+port+"/json/"+route,{signal:AbortSignal.timeout(9000)})).json();
    const version = await get("version").catch(()=>null);
    if(!version || new URL(version.webSocketDebuggerUrl).pathname!==browserPath) return;
    // On a first boot the per-user runtime can expose /version before /list.
    const targets = await get("list").catch(()=>[]);
    return targets.find(t=>new URL(t.webSocketDebuggerUrl).port===port && t.type==="page" && /^https?:\/\/tauri\.localhost\//.test(t.url));
  },"isolated WebView2",97000);
  clearInterval(timer);
  assert.match(page.webSocketDebuggerUrl,/^ws:\/\/(127\.0\.0\.1|localhost):\d+\/devtools\/page\//);
  const ws = socket = new WebSocket(page.webSocketDebuggerUrl);
  await Promise.race([once(ws,"open"),delay(14000,null,{ref:false}).then(()=>{throw Error("socket timeout")})]);
  let id=0;
  const evaluate = expression => new Promise((resolve,reject)=>{
    const seq=++id;
    const timer=setTimeout(()=>{ws.removeEventListener("message",receive);reject(Error("evaluation timeout"));},70000);
    function receive(e) {
      const r=JSON.parse(e.data);
      if (r.id!==seq) return;
      clearTimeout(timer);
      ws.removeEventListener("message",receive);
      if (r.error || r.result.exceptionDetails) reject(Error(r.result?.exceptionDetails?.exception?.description || "WebView2 error"));
      else resolve(r.result.result.value);
    }
    ws.addEventListener("message",receive);
    ws.send(JSON.stringify({id:seq,method:"Runtime.evaluate",params:{expression,returnByValue:true,awaitPromise:true}}));
  });
  await waitFor(()=>evaluate("!!window.__TAURI_INTERNALS__ && !!document.querySelector('#root')"),"app");
  const ua=await evaluate("navigator.userAgent");
  assert.match(ua,/Edg[\/A-Za-z]*/);
  console.log("WebView2",ua.match(/Edg[^ ]+/)?.[0], "pid", proc.pid);
  return evaluate;
}
async function stop() {
  socket?.close();
  const proc=child;
  if(proc && proc.exitCode===null && proc.signalCode===null) {
    const done=once(proc,"exit");
    proc.kill("SIGKILL");
    await Promise.race([done,delay(5000,null,{ref:false}).then(()=>{throw Error("test child exit timeout")})]);
  }
  await delay(1500);
}
const getKey="localStorage.getItem("+JSON.stringify(key)+")";
try {
  const evaluate=await launch();
  if(mode==="smoke") {
    const view=await waitFor(()=>evaluate(`(() => {
      const root = document.getElementById("root");
      const nav = root?.querySelector("nav");
      if (!nav || !/优化大师|Optimizer/i.test(nav.innerText)) return null;
      return {buttons: root.querySelectorAll("button").length, content: root.innerText.length};
    })()`),"mounted workbench",90000);
    assert.ok(view.buttons >= 5 && view.content > 50);
    console.log(JSON.stringify({ok:true,mode,view}));
  } else if(mode==="seed") {
    await evaluate("localStorage.setItem("+JSON.stringify(key)+","+JSON.stringify(seed)+")");
    assert.equal(hash(await evaluate(getKey)),hash(seed));
    await delay(2500);
    await stop();
    const cold=await launch();
    assert.equal(hash(await cold(getKey)),hash(seed));
  } else {
    const dir=path.join(home,"chats","panels");
    const name=await waitFor(()=>fs.existsSync(dir) && fs.readdirSync(dir).find(s=>/^[a-f0-9]{64}\.json$/.test(s)),"file commit");
    const snapshot=path.join(dir,name);
    await waitFor(async()=>await evaluate(getKey)===null,"old key removal");
    assert.equal(hash(read(snapshot+".legacy")),hash(seed));
    assert.equal(read(nativePath),native);
    const more=JSON.stringify([...JSON.parse(seed),{kind:"text",role:"assistant",text:"extra"}]);
    assert.equal(hash(read(snapshot)),hash(mode==="verify"?seed:more));
    const ipc="window.__TAURI_INTERNALS__.invoke";
    assert.deepEqual(await evaluate(ipc+"('term_active_ids')"),[]);
    if(mode==="verify") {
      const revision=await evaluate(ipc+"('panel_history_load',{taskId:'demo-claude'}).then(x=>x.revision)");
      const args={taskId:"demo-claude",raw:more,expectedRevision:revision};
      const saved=await evaluate(ipc+"('panel_history_save',"+JSON.stringify(args)+")");
      assert.match(saved,/^[a-f0-9]{64}$/);
      await stop(); // forced process loss immediately after durable acknowledgement
      assert.equal(hash(read(snapshot)),hash(more));
    } else {
      const refused=await evaluate(ipc+"('panel_history_save',{taskId:'demo-claude',raw:'[]',expectedRevision:null}).then(()=>false,()=>true)");
      assert.equal(refused,true);
      // Launch an idle PTY only in our test instance. A second request must
      // focus the same window. The main webview must not be able to close it.
      const open=ipc+"('open_terminal_window',"+JSON.stringify({cwd:root,cmd:null})+")";
      const ids=()=>evaluate(ipc+"('term_active_ids')");
      assert.equal(await evaluate(open),"opened");
      const first=await waitFor(async()=>{
        const live=await ids();
        return live.length && live;
      },"terminal");
      assert.equal(first.length,1);
      assert.equal(await evaluate(open),"focused");
      const other=await evaluate(ipc+"('term_close',"+JSON.stringify({sessionId:first[0]})+").then(()=>false,e=>String(e))");
      assert.match(other,/终端属于其他窗口/);
      await delay(800);
      assert.deepEqual(await ids(),first);
      assert.equal(hash(read(snapshot)),hash(more));
    }
  }
  if(mode!=="smoke") console.log(JSON.stringify({ok:true,mode,rows:5000,bytes:Buffer.byteLength(seed),sha256:hash(seed)}));
} finally { await stop(); }
