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
      return `import React,{useState} from "react"; import {createRoot} from "react-dom/client";
        import {VoiceInput} from "/src/VoiceInput"; import {AudioReviewPanel} from "/src/AudioReviewPanel"; import "/src/styles.css";
        function Fixture() { const [draft,setDraft]=useState("原草稿"), [turn,setTurn]=useState("turn-a"), [msg,setMsg]=useState("");
          return <><textarea aria-label="草稿" value={draft} onChange={e=>setDraft(e.target.value)}/>
            <VoiceInput key={turn} datasetId="fixture" sessionId="session" turnId={turn} draft={draft}
            onTranscript={s=>setDraft(d=>d+s)} notify={s=>setMsg(s)}/><p role="status">{msg}</p>
            <button onClick={()=>setTurn("turn-b")}>切换测试题</button></> }
        const data={state:{datasetId:"fixture",applications:[],jobs:[],interviews:[],providers:[]}};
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
    const f = window.fixture = { mode, jobs: [], commands: [], stops: 0, closed: 0, node: null, track: null, release: null };
    const provider = { purpose: "asr", version: "v", endpoint: "http://127.0.0.1", model: "受控模型", name: "本机替身" };
    Object.defineProperty(navigator, "mediaDevices", { value: { async getUserMedia() {
      if (mode === "denied" || mode === "missing") throw new DOMException("synthetic", mode === "denied" ? "NotAllowedError" : "NotFoundError");
      if (mode === "late") await new Promise(resolve => { f.release = resolve; });
      const track = f.track = { onended: null, stop() { f.stops++; } };
      return { getTracks() { return [track]; }, getAudioTracks() { return [track]; } };
    } } });
    class FNode { connect(node) { return node; } disconnect() {} }
    window.AudioContext = class {
      sampleRate = 16000; state = "running"; destination = new FNode();
      audioWorklet = { async addModule(url) { if (new URL(url, location.href).origin !== location.origin) throw Error("跨域 worklet"); } };
      createMediaStreamSource() { return new FNode(); } createGain() { return Object.assign(new FNode(), { gain: { value: 0 } }); }
      async resume() {} async close() { this.state = "closed"; f.closed++; }
    };
    window.AudioWorkletNode = class extends FNode {
      constructor() { super(); f.node = this; }
      port = { onmessage: null, postMessage: value => { if (value === "finish") this.port.onmessage({ data: "finished" }); } };
    };
    f.samples = () => f.node.port.onmessage({ data: Int16Array.of(1000, -1000, 0) });
    f.complete = () => { const j = f.jobs[0]; j.status = "completed"; j.parts[0].status = "completed"; j.parts[0].body = "识别文字"; };
    window.__TAURI_INTERNALS__ = { async invoke(name, args) {
      if (name !== "request" || args.request.kind !== "audio") throw Error("意外 IPC");
      const cmd = args.request.command;
      f.commands.push(cmd.kind);
      const j = f.jobs.find(j => j.id === cmd.jobId);
      switch (cmd.kind) {
        case "voice_list": return structuredClone({ jobs: f.jobs.filter(j => j.turnId === cmd.turnId && j.status !== "discarded"), provider });
        case "begin_voice": {
          const job = { id: crypto.randomUUID(), turnId: cmd.turnId, status: "recording", revision: 1, hasTemporaryFile: false, inserted: false, parts: [] };
          f.jobs.push(job); return structuredClone(job);
        }
        case "voice_chunk": assertLocal(); j.hasTemporaryFile = true; return cmd.sequence + 1;
        case "seal_voice": if (!j.hasTemporaryFile) { j.status = "discarded"; throw { code: "EMPTY", message: "未收到麦克风采样" }; }
          j.parts = [{ id: "p", status: "pending", body: "", error: null }]; j.status = "ready"; return structuredClone(j);
        case "start": j.status = "running"; return structuredClone({ job: j });
        case "attach_voice": return { text: j.parts[0].body };
        case "confirm_voice": j.inserted = true; return null;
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
  await page.getByRole("button", { name: "录制回答" }).click();
  return page;
}
test("授权拒绝和无设备时保留原草稿并关闭录音授权", async t => {
  for (const mode of ["denied", "missing"]) {
    const p = await fixture(t, mode);
    await p.getByRole("status").filter({ hasText: mode === "denied" ? "权限已拒绝" : "未找到" }).waitFor();
    assert.equal(await p.getByLabel("草稿").inputValue(), "原草稿");
    assert.equal(await p.evaluate(() => window.fixture.commands.includes("start")), false);
  }
});
test("取消权限等待后，晚到的设备轨道被释放", async t => {
  const p = await fixture(t, "late");
  await p.waitForFunction(() => !!window.fixture.release);
  await p.getByRole("button", { name: "取消录音" }).click();
  await p.evaluate(() => window.fixture.release());
  await p.waitForFunction(() => window.fixture.stops > 0);
  assert.equal(await p.getByLabel("草稿").inputValue(), "原草稿");
  assert.equal(await p.evaluate(() => window.fixture.commands.includes("start")), false);
});
test("识别只进入本题输入框，草稿变化时可手工插入", async t => {
  for (const changed of [false, true]) {
    const p = await fixture(t);
    await p.getByRole("button", { name: "结束并转写" }).waitFor();
    await p.evaluate(() => window.fixture.samples());
    await p.getByRole("button", { name: "结束并转写" }).click();
    await p.waitForFunction(() => window.fixture.commands.includes("start"));
    if (changed) await p.getByLabel("草稿").fill("打字补充");
    await p.evaluate(() => window.fixture.complete());
    if (changed) {
      await p.getByRole("button", { name: "插入当前草稿" }).waitFor();
      assert.equal(await p.getByLabel("草稿").inputValue(), "打字补充");
      await p.getByRole("button", { name: "插入当前草稿" }).click();
    }
    await p.waitForFunction(() => window.fixture.commands.includes("confirm_voice"));
    assert.equal(await p.getByLabel("草稿").inputValue(), (changed ? "打字补充" : "原草稿") + "识别文字");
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
  const p = await fixture(t);
  await p.getByRole("button", { name: "结束并转写" }).waitFor();
  await p.evaluate(() => window.fixture.samples());
  await p.getByRole("button", { name: "结束并转写" }).click();
  await p.waitForFunction(() => window.fixture.commands.includes("start"));
  await p.getByRole("button", { name: "切换测试题" }).click();
  await p.waitForFunction(() => window.fixture.commands.includes("stop"));
  assert.equal(await p.getByLabel("草稿").inputValue(), "原草稿");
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
