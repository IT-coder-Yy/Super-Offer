import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

let server, browser, address;
const entry = "virtual:knowledge-test";
const fixture = `
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {KnowledgePanel} from "/src/KnowledgePanel.tsx";
const state = {datasetId:"fixture", revision:0, applications:[], interviews:[], jobs:[]};
const workspace = {state};
function Fixture() {
  const [origin,setOrigin]=useState(null);
  window.openKnowledgeOrigin=setOrigin;
  return React.createElement(KnowledgePanel, {
    workspace,origin,reload:async()=>workspace,notify:()=>{},onDirty:b=>window.unsaved=b,
    onPractice:o=>window.practice=o,onOpenReport:r=>window.report=r,onOpenSession:s=>window.session=s
  });
}
createRoot(document.getElementById("root")).render(React.createElement(Fixture));
`;
before(async () => {
  server = await createServer({
    configFile: false, envFile: false, publicDir: false, logLevel: "error",
    cacheDir: resolve(".s0-work/knowledge-panel-vite-cache"),
    server: {host: "127.0.0.1", port: 0, watch: null, hmr: false},
    plugins: [react(), {
      name: "knowledge-test-fixture",
      resolveId(id) { if (id === entry) return "\0" + entry; },
      load(id) { if (id === "\0" + entry) return fixture; },
      configureServer(s) {
        s.middlewares.use(async (req, res, next) => {
          if (req.url !== "/knowledge-test") return next();
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(await s.transformIndexHtml(req.url, '<html><head></head><body><div id="root"></div><script type="module">import "virtual:knowledge-test";</script></body></html>'));
        });
      },
    }],
  });
  await server.listen();
  address = "http://127.0.0.1:" + server.httpServer.address().port;
  if (process.env.SUPER_OFFER_TEST_BROWSER) {
    browser = await chromium.launch({executablePath:process.env.SUPER_OFFER_TEST_BROWSER});
  } else {
    try { browser = await chromium.launch({channel:"msedge"}); }
    catch { browser = await chromium.launch({channel:"chrome"}); }
  }
});
after(async () => { await browser?.close(); await server?.close(); });

async function setup(t) {
  const context = await browser.newContext();
  const external = [], errors = [];
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === address) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(() => {
    const base = {group:"408",tag:"网络",answer:"合成简答",followUp:"合成追问",followUpAnswer:"合成追答",
      pitfall:"合成误区",scope:"受控测试",sourceTitle:"合成出处",sourceUrl:"https://example.org/reference",reviewedOn:"2026-12-01"};
    const a = {...base,id:"q-current",questionId:"cs-01",prompt:"新版题干甲"};
    const old = {...a,id:"q-old",prompt:"历史题干甲"};
    const b = {...base,id:"q-other",questionId:"cs-02",prompt:"另一道题乙"};
    const report = {reportId:"report-01",weaknessIndex:1};
    const oldNote = {id:"n-old",noteId:"cs-01",body:"当时笔记原文",questionVersionId:old.id,
      savedAt:"2026-10-01T12:00:00Z",origin:{...report,questionVersionId:old.id},link:{}};
    const newNote = {...oldNote,id:"n-new",body:"后来改过的笔记",questionVersionId:a.id,savedAt:"2026-10-02T12:00:00Z"};
    const notes = [newNote,oldNote], writes = window.writes = [];
    const history = {id:"r",questionVersionId:old.id,activity:"practice",savedAt:oldNote.savedAt,
      origin:{...oldNote.origin,noteVersionId:"n-old"},link:{sessionId:"practice-01"}};
    window.__TAURI_INTERNALS__ = {async invoke(_name,args) {
      const c=args.request.command;
      switch (c.action) {
        case "list": return {revision:0,questions:[a,b],sessions:[]};
        case "source": return {reportId:"report-01",sessionId:"original",applicationId:null,bindings:[{id:"n-old",kind:"note",prompt:old.prompt,origin:{...oldNote.origin,noteVersionId:"n-old"},sessionId:null}],
          weakness:{title:"第二个薄弱点",practicePrompt:"补充残留处理"}};
        case "detail": {
          const q=[a,old,b].find(x=>x.id===c.questionVersionId);
          return {question:q,versions:q===b?[b]:[a,old],notes:q===b?[]:notes,records:q===b?[]:[history],revision:writes.length};
        }
        case "save_note": writes.push(c); notes.unshift({...newNote,id:"saved",body:c.body,questionVersionId:c.questionVersionId}); return {};
        case "mark_studied": writes.push(c); return {};
        default: throw Error("未定义的合成操作 " + c.action);
      }
    }};
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[]);});
  await page.goto(address+"/knowledge-test");
  await page.getByRole("heading",{name:"新版题干甲"}).waitFor();
  return page;
}

test("历史引用显示旧题及所指笔记，复练与原报告能按标识返回", async t => {
  const page=await setup(t);
  await page.evaluate(()=>window.openKnowledgeOrigin({reportId:"report-01",weaknessIndex:1}));
  await page.getByText("已关联资料（1）",{exact:true}).click();
  await page.getByRole("button",{name:"笔记 · 历史题干甲"}).click();
  await page.getByRole("heading",{name:"历史题干甲"}).waitFor();
  await page.getByText("第二个薄弱点",{exact:true}).waitFor();
  const fixed=page.locator("section").filter({has:page.getByRole("heading",{name:"本场引用的笔记"})});
  await fixed.getByText("当时笔记原文",{exact:true}).waitFor();
  assert.equal(await fixed.getByText("后来改过的笔记",{exact:true}).count(),0);
  await page.getByRole("button",{name:"练这道题",exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.practice),{questionVersionId:"q-old",reportId:"report-01",weaknessIndex:1,correctionId:null,noteVersionId:"n-old"});
  await page.getByRole("button",{name:"打开复练场次"}).click();
  assert.equal(await page.evaluate(()=>window.session),"practice-01");
  await page.getByRole("region",{name:"定向学习来源"}).getByRole("button",{name:"原报告 · 薄弱点 2"}).click();
  assert.equal(await page.evaluate(()=>window.report),"report-01");
});

test("选题切换保留未保存草稿，显式落盘后仍可独立学习", async t => {
  const page=await setup(t);
  const note=page.getByRole("textbox",{name:"个人笔记"});
  await note.fill("我的草稿");
  const index=page.getByRole("complementary",{name:"题目目录"});
  await index.getByRole("button",{name:/另一道题乙/}).click();
  await page.getByRole("heading",{name:"另一道题乙"}).waitFor();
  assert.equal(await note.inputValue(),"");
  assert.equal(await page.evaluate(()=>window.unsaved),true);
  await index.getByRole("button",{name:/新版题干甲/}).click();
  await page.getByRole("heading",{name:"新版题干甲"}).waitFor();
  assert.equal(await note.inputValue(),"我的草稿");
  await page.getByRole("button",{name:"保存笔记",exact:true}).click();
  await page.waitForFunction(()=>window.writes.length===1 && !window.unsaved);
  const saved=await page.evaluate(()=>window.writes[0]);
  assert.equal(saved.previousVersionId,"n-new");
  assert.equal(saved.body,"我的草稿");
  await page.getByRole("button",{name:"记为已学习"}).click();
  await page.waitForFunction(()=>window.writes.length===2);
  assert.equal(await page.evaluate(()=>window.writes[1].origin.reportId),null);
});
