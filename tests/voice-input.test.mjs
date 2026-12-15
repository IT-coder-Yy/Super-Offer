import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

let server, browser, origin;
before(async () => {
  const harness = {
    name: "voice-input-controlled-fixture",
    resolveId(id) { if (id === "/s4-voice-fixture.tsx") return resolve("tests/s4-voice-fixture.tsx"); },
    load(id) {
      if (!id.endsWith("tests/s4-voice-fixture.tsx")) return;
      return `import React,{useCallback,useState} from "react"; import {createRoot} from "react-dom/client";
        import {InterviewPanel} from "/src/InterviewPanel"; import {AudioReviewPanel} from "/src/AudioReviewPanel"; import "/src/styles.css";
        function Fixture() { const [msg,setMsg]=useState(""), [shown,show]=useState(true), [visit,reopen]=useState(0);
          const notify=useCallback(s=>setMsg(s),[]);
          return <><InterviewPanel key={visit} workspace={data} visible={shown} reload={async()=>data} onDirty={()=>{}} notify={notify}/><p role="status">{msg}</p>
            <button onClick={()=>reopen(v=>v+1)}>重开面试页面</button>
            <button onClick={()=>show(!shown)}>{shown?"离开文字面试":"返回文字面试"}</button>
            <button onClick={()=>{window.fixture.session.turns[0].id="turn-b";window.fixture.session.revision++}}>切换测试题</button></> }
        const data={state:{datasetId:"fixture",applications:[],jobs:[],interviews:[],providers:[],tasks:[],profiles:[]}};
        createRoot(document.getElementById("root")).render(location.hash==="#audio" ? <main style={{margin:"1rem",maxWidth:"75vw"}}><AudioReviewPanel workspace={data} reload={async()=>data} notify={()=>{}} onDirty={()=>{}}/></main> : <Fixture/>);`;
    },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== "/voice-fixture.html") return next();
        const html = await vite.transformIndexHtml(req.url, '<html><body><div id="root"></div><script type="module" src="/s4-voice-fixture.tsx"></script></body></html>');
        res.setHeader("Content-Type", "text/html"); res.end(html);
      });
    },
  };
  server = await createServer({ configFile: false, publicDir: false, plugins: [harness, react()],
    cacheDir: resolve(".s0-work/s4-voice-vite"), optimizeDeps: { include: ["react", "react-dom/client", "@tauri-apps/api/core"] },
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error" });
  await server.listen();
  origin = "http://127.0.0.1:" + server.httpServer.address().port;
  if (process.env.SUPER_OFFER_TEST_BROWSER) browser = await chromium.launch({ executablePath: process.env.SUPER_OFFER_TEST_BROWSER });
  else { try { browser = await chromium.launch({ channel: "msedge" }); } catch { browser = await chromium.launch({ channel: "chrome" }); } }
});
after(async () => { await browser?.close(); await server?.close(); });

async function fixture(t, mode = "granted") {
  const context = await browser.newContext();
  const errors = [];
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(mode => {
    const f = window.fixture = { mode, jobs: [], commands: [], stops: 0, closed: 0, node: null, track: null, release: null, gates: {} };
    f.hold = kind => { const gate = {}; gate.promise = new Promise(resolve => { gate.open = resolve; }); f.gates[kind] = gate; };
    f.pause = async kind => {
      const gate = f.gates[kind];
      if (gate && !gate.entered) { gate.entered = true; await gate.promise; }
    };
    const provider = { purpose: "asr", version: "v", endpoint: "http://127.0.0.1", model: "受控模型", name: "本机替身" };
    f.session = { id:"session", revision:1, role:"合成面试", mode:"practice", status:"waiting_answer", draft:"原草稿",
      createdAt:"2026-01-01T00:00:00Z", finished:false, sources:[], turns:[{id:"turn-a",mainNumber:1,followUp:0,question:"合成题",evidenceIds:[]}] };
    const sessionView = (session=f.session) => structuredClone({session,reports:[],reportEvidence:{}});
    f.draftWrites = [];
    Object.defineProperty(navigator, "mediaDevices", { value: { async getUserMedia() {
      if (mode === "denied" || mode === "missing") throw new DOMException("synthetic", mode === "denied" ? "NotAllowedError" : "NotFoundError");
      if (mode === "late") await new Promise(resolve => { f.release = resolve; });
      const track = f.track = { onended: null, stop() { f.stops++; } };
      return { getTracks() { return [track]; }, getAudioTracks() { return [track]; } };
    } } });
    class FNode { connect(node) { return node; } disconnect() {} }
    window.AudioContext = class {
      sampleRate = 16000; state = "running"; resumes = 0; destination = new FNode();
      constructor() { f.context = this; }
      audioWorklet = { async addModule(url) { if (new URL(url, location.href).origin !== location.origin) throw Error("跨域 worklet"); } };
      createMediaStreamSource() { return new FNode(); } createGain() { return Object.assign(new FNode(), { gain: { value: 0 } }); }
      async resume() { this.state = "running"; this.resumes++; }
      async suspend() { this.state = "suspended"; }
      async close() { this.state = "closed"; f.closed++; }
    };
    window.AudioWorkletNode = class extends FNode {
      constructor() { super(); f.node = this; }
      port = { onmessage: null, postMessage: value => { if (value === "finish") {
        f.finishState = f.context.state;
        if (f.closedPort) throw new DOMException("合成尾帧通道已关闭", "InvalidStateError");
        if (f.tail) this.port.onmessage({ data: Int16Array.from(f.tail) });
        this.port.onmessage({ data: "finished" });
      } } };
    };
    f.samples = () => f.node.port.onmessage({ data: Int16Array.of(1000, -1000, 0) });
    f.complete = () => { const j = f.jobs[0]; j.status = "completed"; j.parts[0].status = "completed"; j.parts[0].body = "识别文字"; };
    window.__TAURI_INTERNALS__ = { async invoke(name, args) {
      if (name !== "request") throw Error("意外 IPC");
      const cmd = args.request.command;
      if (args.request.kind === "source" && cmd.kind === "list") return {versions:[]};
      if (!["audio","interview"].includes(args.request.kind)) throw Error("意外 IPC");
      f.commands.push(cmd.kind);
      await f.pause(cmd.kind);
      if (f.fail === cmd.kind) { f.fail = null; throw {code:"WRITE_FAILED",message:"受控单次失败"}; }
      const j = f.jobs.find(j => j.id === cmd.jobId);
      const session = f.second && cmd.sessionId === f.second.id ? f.second : f.session;
      switch (cmd.kind) {
        case "list": return structuredClone(f.second ? [f.session,f.second] : [f.session]);
        case "get": return sessionView(session);
        case "create":
          f.second = {...structuredClone(f.session),id:"second",revision:1,role:"乙场",draft:"",status:"ready",turns:[]};
          return sessionView(f.second);
        case "save_draft":
          f.draftWrites.push({sessionId:cmd.sessionId,text:cmd.text});
          session.draft=cmd.text; session.revision++; return sessionView(session);
        case "answer":
          session.turns.at(-1).answer={id:cmd.operationId,text:cmd.text,savedAt:"2026-01-01T00:01:00Z"};
          session.draft=""; session.revision++; session.status="paused"; return sessionView(session);
        case "voice_list": return structuredClone({ jobs: f.jobs.filter(j => j.turnId === cmd.turnId && j.status !== "discarded"), provider });
        case "begin_voice": {
          const job = { id: crypto.randomUUID(), turnId: cmd.turnId, status: "recording", revision: 1, hasTemporaryFile: false, inserted: false, parts: [] };
          f.jobs.push(job); return structuredClone(job);
        }
        case "voice_chunk": assertLocal(); if (j.status !== "recording") throw { code: "CANCELLED", message: "录音已结束" };
          j.samples ??= []; j.samples.push(...cmd.samples); j.hasTemporaryFile = true; return cmd.sequence + 1;
        case "seal_voice": {
          if (!["recording","interrupted"].includes(j.status)) throw { code: "CANCELLED", message: "录音已结束" };
          if (f.failSeal) { f.failSeal=false; j.status="interrupted"; throw {code:"WRITE_FAILED",message:"封存暂时失败"}; }
          if (!j.hasTemporaryFile) { j.status = "discarded"; throw { code: "EMPTY", message: "未收到麦克风采样" }; }
          j.parts = [{ id: "p", status: "pending", body: "", error: null }]; j.status = "ready";
          const result = structuredClone(j); await f.pause("seal_reply"); return result;
        }
        case "start": j.status = "running"; return structuredClone({ job: j });
        case "attach_voice": {
          const parts=j.parts.filter(p=>p.body && !j.insertedPartIds?.includes(p.id));
          return {text:parts.map(p=>p.body).join("\n"),partIds:parts.map(p=>p.id)};
        }
        case "confirm_voice": {
          if (j.status==="discarded") throw {code:"INVALID_INPUT",message:"没有可插入的语音文字。"};
          if (!cmd.partIds.every(id => j.insertedPartIds?.includes(id))) {
            if (f.session.draft!==cmd.baseDraft || f.session.revision!==cmd.expectedRevision) throw {code:"VERSION_CONFLICT",message:"草稿版本变化"};
            f.session.draft=cmd.baseDraft.slice(0,cmd.start)+cmd.preview+cmd.baseDraft.slice(cmd.end);
            f.session.revision++;
            j.insertedPartIds=[...(j.insertedPartIds??[]),...cmd.partIds]; j.inserted=true;
          }
          const next=sessionView(); await f.pause("confirm_reply");
          if (f.fail==="confirm_reply") { f.fail=null; throw {code:"WRITE_FAILED",message:"持久回执在返回时断开"}; }
          return next;
        }
        case "cancel_voice": j.status = "discarded"; j.hasTemporaryFile = false; return null;
        case "stop": j.status = "cancelled"; return null;
        default: throw Error("意外命令 " + cmd.kind);
      }
      function assertLocal() { if (!Array.isArray(cmd.samples) || cmd.sampleRate !== 16000) throw Error("采样错误"); }
    } };
  }, mode);
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message)); page.setDefaultTimeout(10000);
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  await page.goto(origin + "/voice-fixture.html");
  await page.getByRole("combobox").selectOption("session");
  await page.getByLabel("当前回答", {exact:true}).evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));
  await page.getByRole("button", { name: "录制回答" }).click();
  return page;
}
test("授权拒绝和无设备时保留原草稿并关闭录音授权", async t => {
  for (const mode of ["denied", "missing"]) {
    const p = await fixture(t, mode);
    await p.getByRole("status").filter({ hasText: mode === "denied" ? "权限已拒绝" : "未找到" }).waitFor();
    assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
    assert.equal(await p.evaluate(() => window.fixture.commands.includes("start")), false);
    assert.deepEqual(await p.evaluate(() => window.fixture.jobs.map(j => [j.status, j.hasTemporaryFile])), [["discarded",false]]);
  }
});
test("取消权限等待后，晚到的设备轨道被释放", async t => {
  const p = await fixture(t, "late");
  await p.waitForFunction(() => !!window.fixture.release);
  await p.getByRole("button", { name: "取消录音" }).click();
  await p.evaluate(() => window.fixture.release());
  await p.waitForFunction(() => window.fixture.stops > 0);
  assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
  assert.equal(await p.evaluate(() => window.fixture.commands.includes("start")), false);
});
test("识别只进入本题输入框，草稿变化时可手工插入", async t => {
  for (const changed of [false, true]) {
    const p = await fixture(t);
    await p.getByRole("button", { name: "结束并转写" }).waitFor();
    await p.evaluate(() => window.fixture.samples());
    await p.getByRole("button", { name: "结束并转写" }).click();
    await p.waitForFunction(() => window.fixture.commands.includes("start"));
    if (changed) await p.getByLabel("当前回答", {exact:true}).fill("打字补充");
    await p.evaluate(() => window.fixture.complete());
    if (changed) {
      await p.getByRole("button", { name: "插入当前草稿" }).waitFor();
      assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "打字补充");
      await p.getByRole("button", { name: "插入当前草稿" }).click();
    }
    await p.waitForFunction(() => window.fixture.commands.includes("confirm_voice"));
    assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), (changed ? "打字补充" : "原草稿") + "识别文字");
    assert.equal(await p.evaluate(() => window.fixture.jobs[0].hasTemporaryFile), true);
    assert.ok(await p.evaluate(() => window.fixture.closed > 0 && window.fixture.stops > 0));
  }
});
test("设备中断或零采样时不自动转写，换题后停止未完成转写", async t => {
  const empty = await fixture(t);
  await empty.getByRole("button", { name: "结束并转写" }).click();
  await empty.getByRole("status").filter({ hasText: "未收到" }).waitFor();
  assert.equal(await empty.evaluate(() => window.fixture.commands.includes("start")), false);
  const lost = await fixture(t);
  await lost.getByRole("button", { name: "结束并转写" }).waitFor();
  await lost.evaluate(() => window.fixture.samples());
  await lost.waitForFunction(() => window.fixture.commands.includes("voice_chunk"));
  await lost.evaluate(() => window.fixture.track.onended());
  await lost.getByRole("status").filter({ hasText: "断开" }).waitFor();
  assert.equal(await lost.evaluate(() => window.fixture.commands.includes("start")), false);
  await lost.getByRole("button", { name: "录制回答" }).click();
  await lost.getByRole("button", { name: "结束并转写" }).waitFor();
  assert.equal(await lost.getByText(/麦克风已断开/).count(), 0);
  await lost.getByRole("button", { name: "取消录音" }).click();
  assert.equal(await lost.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
  const p = await fixture(t);
  await p.getByRole("button", { name: "结束并转写" }).waitFor();
  await p.evaluate(() => window.fixture.samples());
  await p.getByRole("button", { name: "结束并转写" }).click();
  await p.waitForFunction(() => window.fixture.commands.includes("start"));
  await p.getByRole("button", { name: "切换测试题" }).click();
  await p.waitForFunction(() => window.fixture.commands.includes("stop"));
  assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
});
async function startRecognition(t) {
  const p = await fixture(t);
  await p.getByRole("button", {name:"结束并转写"}).waitFor();
  await p.evaluate(() => window.fixture.samples());
  await p.getByRole("button", {name:"结束并转写"}).click();
  await p.waitForFunction(() => window.fixture.commands.includes("start"));
  return p;
}
const button = (p, name) => p.getByRole("button", {name,exact:true});
const answerBox = p => p.getByLabel("当前回答", {exact:true});
async function failInsertion(p) {
  await p.evaluate(() => { const f=window.fixture; f.fail="confirm_voice"; f.complete(); });
  await button(p,"重新读取已存草稿").waitFor();
}
test("建乙场前将待回填只保存到甲场，两步各自失败也能原地重试", async t => {
  for (const fail of [null, "confirm_voice", "create"]) {
    const p=await startRecognition(t);
    await button(p,"新建文字面试").click();
    const dialog=p.getByRole("dialog",{name:"新建文字面试"});
    await dialog.waitFor();
    await failInsertion(p);
    if (fail) {
      await p.evaluate(kind=>{window.fixture.fail=kind;},fail);
      await button(p,"保存场次").click();
      await p.waitForFunction(()=>window.fixture.fail===null, null, {timeout:2000});
      assert.ok(await dialog.isVisible());
      assert.equal(await p.evaluate(()=>!!window.fixture.second),false);
      assert.equal(await p.evaluate(()=>window.fixture.session.draft),fail==="create"?"原草稿识别文字":"原草稿");
    }
    await button(p,"保存场次").click();
    await dialog.waitFor({state:"hidden"});
    await p.waitForFunction(()=>window.fixture.jobs[0].inserted, null, {timeout:2000});
    const stored=await p.evaluate(()=>{const f=window.fixture;return [f.session.draft,f.second.draft,f.jobs[0].insertedPartIds,f.draftWrites];});
    assert.deepEqual(stored,["原草稿识别文字","",["p"],[]]);
    assert.equal(await answerBox(p).inputValue(),"");
    await p.getByLabel("已保存场次",{exact:true}).selectOption("session");
    await p.waitForFunction(()=>document.querySelector('textarea[aria-label="当前回答"]').value==="原草稿识别文字");
  }
});
test("明确丢弃失败回填后，普通手写答案可以保存、重开和发送", async t => {
  const p=await startRecognition(t);
  await failInsertion(p);
  await p.evaluate(()=>{window.fixture.fail="cancel_voice";});
  await button(p,"删除本次录音").click();
  await p.waitForFunction(()=>window.fixture.fail===null);
  assert.ok(await button(p,"重新读取已存草稿").isVisible());
  assert.equal(await p.evaluate(()=>window.fixture.jobs[0].hasTemporaryFile),true);
  await button(p,"删除本次录音").click();
  await p.waitForFunction(()=>window.fixture.jobs[0].status==="discarded");
  await answerBox(p).fill("删除后自己写的回答");
  await button(p,"保存当前输入").click();
  await p.waitForFunction(()=>window.fixture.session.draft==="删除后自己写的回答",null,{timeout:2000});
  assert.equal(await p.evaluate(()=>window.fixture.commands.filter(kind=>kind==="confirm_voice").length),1);
  await button(p,"重开面试页面").click();
  await p.getByLabel("已保存场次",{exact:true}).selectOption("session");
  assert.equal(await answerBox(p).inputValue(),"删除后自己写的回答");
  await button(p,"发送回答").click();
  await p.waitForFunction(()=>window.fixture.session.turns[0].answer?.text==="删除后自己写的回答");
});
test("撤销回填读回期间锁住弹窗，读完后新手写答案可以保存", async t => {
  const p=await startRecognition(t);
  await failInsertion(p);
  await button(p,"重新读取已存草稿").click();
  await p.evaluate(()=>window.fixture.hold("get"));
  await button(p,"用本机已存草稿替换").click();
  await p.waitForFunction(()=>window.fixture.gates.get.entered);
  const dialog=p.getByRole("dialog",{name:"撤销待确认的语音回填"});
  assert.ok(await button(p,"继续编辑").isDisabled());
  assert.ok(await dialog.getByRole("button",{name:"关闭对话框"}).isDisabled());
  await p.keyboard.press("Escape");
  assert.ok(await dialog.isVisible());
  await p.evaluate(()=>window.fixture.gates.get.open());
  await dialog.waitFor({state:"hidden"});
  assert.equal(await answerBox(p).inputValue(),"原草稿");
  await answerBox(p).fill("读回后新输入");
  await button(p,"保存当前输入").click();
  await p.waitForFunction(()=>window.fixture.session.draft==="读回后新输入");
});
test("返回原题首次读取失败后自行找回录音，明确转写才调用服务", async t => {
  const p=await fixture(t);
  await button(p,"结束并转写").waitFor();
  await p.evaluate(()=>window.fixture.samples());
  await button(p,"离开文字面试").click();
  await p.waitForFunction(()=>window.fixture.jobs[0].status==="ready");
  await p.evaluate(()=>{window.fixture.fail="voice_list";});
  await button(p,"返回文字面试").click();
  await p.getByRole("status").filter({hasText:"受控单次失败"}).waitFor();
  await button(p,"转写剩余区段").waitFor({timeout:2500});
  assert.equal(await p.evaluate(()=>window.fixture.commands.includes("start")),false);
  await button(p,"转写剩余区段").click();
  await p.waitForFunction(()=>window.fixture.commands.includes("start"));
});
test("封存首读失败留在原题，可重试保存原采样或明确丢弃",async t=>{
  for (const [retry, failList] of [[true,false],[false,false],[true,true]]) {
    const p=await fixture(t);
    await button(p,"结束并转写").waitFor();
    await p.evaluate(failList=>{
      const f=window.fixture;
      f.samples(); f.fail="seal_voice";
      if (failList) f.hold("voice_list");
    },failList);
    await button(p,"结束并转写").click();
    await p.getByRole("status").filter({hasText:"受控单次失败"}).waitFor();
    if (failList) {
      await p.waitForFunction(()=>window.fixture.gates.voice_list.entered);
      await p.evaluate(()=>{const f=window.fixture; f.fail="voice_list"; f.gates.voice_list.open();});
      await p.waitForFunction(()=>window.fixture.fail===null);
    }
    await button(p,"重新封存录音").waitFor({timeout:2000});
    assert.deepEqual(await p.evaluate(()=>window.fixture.jobs[0].samples),[1000,-1000,0]);
    await button(p,retry?"重新封存录音":"删除本次录音").click();
    await p.waitForFunction(status=>window.fixture.jobs[0].status===status,retry?"ready":"discarded");
    assert.equal(await p.evaluate(()=>window.fixture.jobs[0].hasTemporaryFile),retry);
    assert.equal(await p.evaluate(()=>window.fixture.commands.includes("start")),false);
  }
});
test("回填保存失败后重试，重开原题时草稿与分段回执均只保留一份", async t => {
  const p=await startRecognition(t);
  await p.evaluate(() => { const f=window.fixture; f.fail="confirm_voice"; f.complete(); });
  await p.getByRole("button",{name:"重新读取已存草稿"}).waitFor();
  assert.deepEqual(await p.evaluate(()=>[window.fixture.session.draft,window.fixture.jobs[0].inserted]),["原草稿",false]);
  await p.getByRole("button",{name:"插入当前草稿"}).click();
  await p.waitForFunction(()=>window.fixture.jobs[0].inserted);
  await p.getByRole("button",{name:"重开面试页面"}).click();
  await p.getByRole("combobox").selectOption("session");
  assert.equal(await p.getByLabel("当前回答",{exact:true}).inputValue(),"原草稿识别文字");
  assert.deepEqual(await p.evaluate(()=>[window.fixture.session.draft,window.fixture.jobs[0].insertedPartIds]),["原草稿识别文字",["p"]]);
});
test("草稿版本冲突可读取已存稿，撤销待回填后仍可手工插入", async t => {
  const p=await startRecognition(t);
  await p.evaluate(()=>{const f=window.fixture;f.hold("confirm_voice");f.complete();});
  await p.waitForFunction(()=>window.fixture.gates.confirm_voice.entered);
  await p.evaluate(()=>{const f=window.fixture;f.session.draft="另一处已存编辑";f.session.revision++; f.gates.confirm_voice.open();});
  await p.getByRole("button",{name:"重新读取已存草稿"}).click();
  await p.getByRole("button",{name:"用本机已存草稿替换"}).click();
  await p.waitForFunction(()=>document.querySelector('textarea[aria-label="当前回答"]').value==="另一处已存编辑");
  await p.getByLabel("当前回答",{exact:true}).evaluate(el => el.setSelectionRange(el.value.length,el.value.length));
  await p.getByRole("button",{name:"插入当前草稿"}).click();
  await p.waitForFunction(()=>window.fixture.jobs[0].inserted);
  assert.equal(await p.evaluate(()=>window.fixture.session.draft),"另一处已存编辑识别文字");
});
test("回填已经提交但回执丢失，重试保存不重复插入", async t => {
  const p=await startRecognition(t);
  await p.evaluate(()=>{const f=window.fixture; f.fail="confirm_reply"; f.complete();});
  await p.getByRole("button",{name:"重新读取已存草稿"}).waitFor();
  assert.equal(await p.evaluate(()=>window.fixture.session.draft),"原草稿识别文字");
  await p.getByRole("button",{name:"保存当前输入"}).click();
  await p.waitForFunction(()=>window.fixture.commands.filter(k=>k==="confirm_voice").length===2);
  assert.deepEqual(await p.evaluate(()=>[window.fixture.session.draft,window.fixture.jobs[0].insertedPartIds]),["原草稿识别文字",["p"]]);
  await p.getByRole("button",{name:"重新读取已存草稿"}).waitFor({state:"hidden"});
});
test("封存失败可在原题重新封存，转写由用户另行启动", async t => {
  const p=await fixture(t);
  await p.getByRole("button",{name:"结束并转写"}).waitFor();
  await p.evaluate(()=>{const f=window.fixture; f.samples(); f.failSeal=true;});
  await p.getByRole("button",{name:"结束并转写"}).click();
  await button(p,"重新封存录音").waitFor();
  await button(p,"离开文字面试").click();
  await button(p,"返回文字面试").click();
  await button(p,"删除本次录音").waitFor();
  await p.getByRole("button",{name:"重新封存录音"}).click();
  await p.getByRole("button",{name:"转写剩余区段"}).waitFor();
  assert.deepEqual(await p.evaluate(()=>[window.fixture.jobs[0].samples,window.fixture.commands.includes("start")]),[[1000,-1000,0],false]);
  await p.getByRole("button",{name:"转写剩余区段"}).click();
  await p.waitForFunction(()=>window.fixture.commands.includes("start"));
});
test("已持久化回执晚到时，继续键入的回答仍能保存", async t => {
  const p=await startRecognition(t);
  await p.evaluate(()=>{ const f=window.fixture;f.hold("confirm_reply");f.complete(); });
  await p.waitForFunction(()=>window.fixture.gates.confirm_reply.entered);
  const draft=p.getByLabel("当前回答",{exact:true});
  assert.equal(await draft.inputValue(),"原草稿识别文字");
  await draft.fill("我把识别结果改写了");
  await p.evaluate(()=>window.fixture.gates.confirm_reply.open());
  await p.waitForFunction(()=>window.fixture.session.draft==="我把识别结果改写了");
  assert.equal(await draft.inputValue(),"我把识别结果改写了");
  assert.deepEqual(await p.evaluate(()=>window.fixture.jobs[0].insertedPartIds),["p"]);
});
test("首次插入后重试另一分段，手工补入时只追加新文字",async t=>{
  const p=await startRecognition(t);
  await p.evaluate(()=>{ const j=window.fixture.jobs[0]; j.status="partial"; j.parts=[{id:"p",status:"completed",body:"第一段"},{id:"q",status:"failed",body:""}]; });
  await p.getByRole("button",{name:"插入当前草稿"}).click();
  await p.waitForFunction(()=>window.fixture.session.draft==="原草稿第一段");
  await p.getByRole("button",{name:"转写剩余区段"}).click();
  await p.evaluate(()=>{const j=window.fixture.jobs[0];j.status="completed";j.parts[1].status="completed";j.parts[1].body="第二段";});
  await p.getByRole("button",{name:"补入新转写区段"}).click();
  await p.waitForFunction(()=>window.fixture.session.draft==="原草稿第一段第二段");
  assert.deepEqual(await p.evaluate(()=>window.fixture.jobs[0].insertedPartIds),["p","q"]);
});
for (const change of ["键入","重新选区"]) {
  test(`转写读回期间${change}，保持手改和选区直到用户点插入`,async t=>{
    const p=await startRecognition(t);
    await p.evaluate(()=>{const f=window.fixture;f.hold("attach_voice");f.complete();});
    await p.waitForFunction(()=>window.fixture.gates.attach_voice.entered);
    const input=p.getByLabel("当前回答",{exact:true});
    if (change==="键入") await input.fill("键盘写的新答案");
    else await input.evaluate(el=>{el.focus();el.setSelectionRange(0,2);});
    await p.evaluate(async()=>{window.fixture.gates.attach_voice.open();await new Promise(resolve=>setTimeout(resolve,0));});
    assert.equal(await input.inputValue(),change==="键入" ? "键盘写的新答案":"原草稿");
    assert.equal(await p.evaluate(()=>window.fixture.commands.includes("confirm_voice")),false);
    if (change==="重新选区") assert.deepEqual(await input.evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,2]);
    await p.getByRole("button",{name:"插入当前草稿"}).click();
    await p.waitForFunction(()=>window.fixture.jobs[0].inserted);
    assert.equal(await p.evaluate(()=>window.fixture.session.draft),change==="键入"?"键盘写的新答案识别文字":"识别文字稿");
  });
}
test("语音进度查询失败一次后自行恢复，ASR 仍只启动一次",async t=>{
  const p=await startRecognition(t);
  await p.evaluate(()=>{window.fixture.fail="voice_list";});
  await p.waitForFunction(()=>window.fixture.fail===null);
  await p.evaluate(()=>window.fixture.complete());
  await p.waitForFunction(()=>window.fixture.jobs[0].inserted);
  assert.equal(await p.evaluate(()=>window.fixture.commands.filter(k=>k==="start").length),1);
});
test("P1 收尾刷新等待时显式取消，不能再发起 ASR", async t => {
  const p = await fixture(t);
  await p.getByRole("button", { name: "结束并转写" }).waitFor();
  await p.evaluate(() => { window.fixture.samples(); window.fixture.hold("voice_list"); });
  await p.getByRole("button", { name: "结束并转写" }).click();
  await p.waitForFunction(() => window.fixture.gates.voice_list.entered);
  await p.getByRole("button", { name: "取消录音" }).click();
  await p.evaluate(async () => {
    window.fixture.gates.voice_list.open();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  const actual = await p.evaluate(() => { const f = window.fixture, j = f.jobs[0]; return {
    starts: f.commands.filter(k => k === "start").length, deletes: f.commands.filter(k => k === "cancel_voice").length,
    status: j.status, file: j.hasTemporaryFile,
  }; });
  t.diagnostic("取消收尾实收 " + JSON.stringify(actual));
  assert.deepEqual(actual, { starts: 0, deletes: 1, status: "discarded", file: false });
  assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
});
test("P1 普通切页封存录音与队列尾部，返回原题可手动转写", async t => {
  const p = await fixture(t);
  await p.getByRole("button", { name: "结束并转写" }).waitFor();
  await p.evaluate(() => { window.fixture.samples(); });
  await p.waitForFunction(() => window.fixture.jobs[0].hasTemporaryFile);
  await p.evaluate(() => { window.fixture.hold("voice_chunk"); window.fixture.samples(); window.fixture.tail = [7]; });
  await p.waitForFunction(() => window.fixture.gates.voice_chunk.entered);
  await p.getByRole("button", { name: "离开文字面试" }).click();
  await p.getByRole("button", { name: "返回文字面试" }).click();
  await p.getByText(/转写目的地：/).waitFor();
  assert.ok(await button(p,"录制回答").isDisabled());
  assert.equal(await p.locator(".audio-voice").getByRole("button",{name:/重新封存|丢弃|删除|取消/}).count(),0);
  await p.evaluate(() => window.fixture.gates.voice_chunk.open());
  await p.waitForFunction(() => window.fixture.commands.some(k => ["seal_voice","cancel_voice"].includes(k)));
  const actual = await p.evaluate(() => { const f = window.fixture, j = f.jobs[0]; return {
    seals: f.commands.filter(k => k === "seal_voice").length, deletes: f.commands.filter(k => k === "cancel_voice").length,
    starts: f.commands.filter(k => k === "start").length, status: j.status, samples: j.samples, resourcesClosed: f.closed > 0 && f.stops > 0,
  }; });
  t.diagnostic("切页收尾实收 " + JSON.stringify(actual));
  assert.deepEqual(actual, { seals: 1, deletes: 0, starts: 0, status: "ready", samples: [1000,-1000,0,1000,-1000,0,7], resourcesClosed: true });
  await p.getByRole("button", { name: "转写剩余区段" }).click();
  await p.waitForFunction(() => window.fixture.commands.includes("start"));
});
for (const [frames, action] of [[1408, "普通切页"], [5376, "普通切页"], [5376, "显式取消"], [1792, "设备断开"], [5376, "设备断开"]]) {
  const discard = action === "显式取消";
  test(`暂停时${action}，${frames} 帧合成录音按用户操作处理`, async t => {
    const p = await fixture(t);
    await p.getByRole("button", { name: "结束并转写" }).waitFor();
    const source = Array.from({ length: frames }, (_, i) => i % 257 - 128);
    await p.evaluate(async samples => {
      const f = window.fixture;
      const whole = samples.length - samples.length % 4096;
      for (let i = 0; i < whole; i += 4096) {
        f.node.port.onmessage({ data: Int16Array.from(samples.slice(i, i + 4096)) });
      }
      f.tail = samples.slice(whole);
      await f.context.suspend();
    }, source);
    if (frames >= 4096) await p.waitForFunction(() => window.fixture.jobs[0].hasTemporaryFile);
    if (action === "设备断开") await p.evaluate(() => window.fixture.track.onended());
    else await p.getByRole("button", { name: discard ? "取消录音" : "离开文字面试" }).click();
    await p.waitForFunction(() => window.fixture.jobs[0].status !== "recording");
    const actual = await p.evaluate(source => {
      const f = window.fixture, j = f.jobs[0];
      const pcm = j.hasTemporaryFile ? j.samples : [];
      return { stored: pcm.length, matches: pcm.length === source.length && pcm.every((v, i) => v === source[i]),
        status: j.status, file: j.hasTemporaryFile, finishState: f.finishState ?? null, resumes: f.context.resumes,
        actions: f.commands.filter(k => ["seal_voice", "cancel_voice", "start"].includes(k)) };
    }, source);
    t.diagnostic(`${action} 合成 ${frames} 帧，实收 ${JSON.stringify(actual)}`);
    assert.deepEqual(actual, { stored: discard ? 0 : frames, matches: !discard, status: discard ? "discarded" : "ready",
      file: !discard, finishState: discard ? null : "suspended", resumes: 1, actions: [discard ? "cancel_voice" : "seal_voice"] });
    assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
    if (!discard) {
      if (action === "普通切页") await p.getByRole("button", { name: "返回文字面试" }).click();
      await p.getByRole("button", { name: "转写剩余区段" }).waitFor();
    }
  });
}
test("封存已经写入时，晚到回执遵循显式丢弃或普通切页的决定", async t => {
  for (const leave of [false, true]) {
    const p = await fixture(t);
    await p.getByRole("button", { name: "结束并转写" }).waitFor();
    await p.evaluate(() => { window.fixture.samples(); window.fixture.hold("seal_reply"); });
    await p.getByRole("button", { name: "结束并转写" }).click();
    await p.waitForFunction(() => window.fixture.gates.seal_reply.entered);
    await p.getByRole("button", { name: leave ? "离开文字面试" : "取消录音" }).click();
    if (leave) await p.getByRole("button", { name: "返回文字面试" }).click();
    await p.evaluate(async () => {
      window.fixture.gates.seal_reply.open();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    const counts = await p.evaluate(() => {
      const f = window.fixture;
      return [f.commands.filter(k => k === "seal_voice").length, f.commands.filter(k => k === "cancel_voice").length,
        f.commands.filter(k => k === "start").length, f.jobs[0].hasTemporaryFile];
    });
    assert.deepEqual(counts, [1,leave ? 0 : 1,0,leave]);
    assert.equal(await p.getByLabel("当前回答", {exact:true}).inputValue(), "原草稿");
    if (leave) await p.getByRole("button", { name: "转写剩余区段" }).waitFor();
  }
});
test("Worklet 收尾同步抛错后仍封存已写入和已排队的采样", async t => {
  const p = await fixture(t);
  await p.getByRole("button", { name: "结束并转写" }).waitFor();
  await p.evaluate(() => window.fixture.samples());
  await p.waitForFunction(() => window.fixture.jobs[0].hasTemporaryFile);
  await p.evaluate(() => {
    const f = window.fixture; f.hold("voice_chunk"); f.samples(); f.samples(); f.closedPort = true;
  });
  await p.waitForFunction(() => window.fixture.gates.voice_chunk.entered);
  await p.getByRole("button", { name: "结束并转写" }).click();
  await p.getByRole("button", { name: "离开文字面试" }).click();
  await p.evaluate(() => window.fixture.gates.voice_chunk.open());
  await p.waitForFunction(() => window.fixture.closed > 0);
  await p.evaluate(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const actual = await p.evaluate(() => {
    const f = window.fixture, j = f.jobs[0];
    return { status: j.status, file: j.hasTemporaryFile, frames: j.samples.length, starts: f.commands.filter(k => k === "start").length };
  });
  t.diagnostic("尾帧通道异常 " + JSON.stringify(actual));
  assert.deepEqual(actual, { status: "ready", file: true, frames: 9, starts: 0 });
  await p.getByRole("button", { name: "返回文字面试" }).click();
  await p.getByRole("button", { name: "转写剩余区段" }).waitFor();
});
test("900 与 1280 像素窗口可依短标签编辑，长稿独占一行", async t => {
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.addInitScript(() => {
    window.__TAURI_INTERNALS__ = { invoke: async () => [] };
  });
  const p = await context.newPage();
  await p.goto(origin + "/voice-fixture.html#audio");
  await p.getByRole("button", {name:"新建手工记录"}).click();
  for (const width of [900,1280]) {
    await p.setViewportSize({width,height:800});
    for (const label of ["申请","真实面试轮次","练习或模拟场次","说话人","来源","文字","记录名称"]) {
      assert.equal(await p.getByLabel(label,{exact:true}).count(),1);
    }
    await p.getByLabel("文字",{exact:true}).fill("逐段校正的长稿。".repeat(60));
    const [speaker,source,body] = await Promise.all(["说话人","来源","文字"].map(l=>p.getByLabel(l,{exact:true}).boundingBox()));
    assert.ok(body.y>=Math.max(speaker.y+speaker.height,source.y+source.height));
    assert.ok(body.width>speaker.width*1.5 && body.x+body.width<=width);
    assert.ok(body.height>=80);
  }
});
