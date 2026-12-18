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
const state = {datasetId:"fixture", revision:0,
  profiles:[{id:"one",name:"研发档案",currentVersionId:"v2",versions:[
    {id:"v1",data:{projects:[{name:"旧项目"}]}},
    {id:"v2",data:{basic:{phone:"本人号码"},family:[{name:"家属姓名"}],skills:{technical:"网络、无匹配技能"},
      projects:[{name:"合成电商",technology:"Redis",contribution:"负责下单",results:"合成成果"}],
      computerSkills:[{name:"Redis"}],education:[{courses:"网络"}],experience:[{company:"合成公司",responsibilities:"维护索引"}],
      answers:[{question:"项目难点是什么？",answer:"处理重复请求"},{question:"还没有作答"}]}}]},
    {id:"two",name:"空白档案",currentVersionId:"v3",versions:[
      {id:"v3",data:{skills:{},projects:[],computerSkills:[],education:[],experience:[],answers:[]}}]}],
  applications:[{id:"app-a",jobSnapshotId:"a"},{id:"app-b",jobSnapshotId:"b"}],
  interviews:[{id:"round-a",applicationId:"app-a",title:"一面"}],
  jobs:[{id:"a",data:{company:"合成甲",title:"研发"}},{id:"b",data:{company:"合成乙",title:"产品"}}]};
const workspace = {state};
function Fixture() {
  const [origin,setOrigin]=useState(null);
  const [visible,setVisible]=useState(true);
  window.openKnowledgeOrigin=setOrigin;
  window.showKnowledge=setVisible;
  return React.createElement(KnowledgePanel, {
    workspace,origin,visible,reload:async()=>workspace,notify:()=>{},onDirty:b=>window.unsaved=b,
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

async function setup(t, historicalLink = {}) {
  const context = await browser.newContext();
  const external = [], errors = [];
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === address) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(historicalLink => {
    const base = {group:"408",tag:"网络",answer:"合成简答",followUp:"合成追问",followUpAnswer:"合成追答",
      pitfall:"合成误区",scope:"受控测试",sourceTitle:"合成出处",sourceUrl:"https://example.org/reference",reviewedOn:"2026-12-01"};
    const a = {...base,id:"q-current",questionId:"cs-01",prompt:"新版题干甲"};
    const old = {...a,id:"q-old",prompt:"历史题干甲"};
    const b = {...base,id:"q-other",questionId:"cs-02",prompt:"另一道题乙",tag:"Redis"};
    const report = {reportId:"report-01",weaknessIndex:1};
    const oldNote = {id:"n-old",noteId:"cs-01",body:"当时笔记原文",questionVersionId:old.id,
      savedAt:"2026-10-01T12:00:00Z",origin:{...report,questionVersionId:old.id},link:historicalLink};
    const newNote = {...oldNote,id:"n-new",body:"后来改过的笔记",questionVersionId:a.id,savedAt:"2026-10-02T12:00:00Z"};
    const notes = [newNote,oldNote], writes = window.writes = [];
    const sessions = [{id:"original",applicationId:"app-a",role:"原场次",createdAt:newNote.savedAt},
      {id:"practice-01",applicationId:"app-a",role:"原薄弱点复练",createdAt:newNote.savedAt},
      {id:"sid-b",applicationId:"app-b",role:"另一场次",createdAt:newNote.savedAt}];
    const history = {id:"r",questionVersionId:old.id,activity:"practice",savedAt:oldNote.savedAt,
      origin:{...oldNote.origin,noteVersionId:"n-old"},link:{sessionId:"practice-01"}};
    window.commands = [];
    window.__TAURI_INTERNALS__ = {async invoke(_name,args) {
      const c=args.request.command;
      window.commands.push(c);
      switch (c.action) {
        case "list": return {revision:0,questions:[a,b],sessions};
        case "source": {
          if (window.holdSource) await new Promise(resolve => {window.resumeSource = () => {window.holdSource=false;resolve();};});
          window.resolvedOrigin = c.origin;
          return {reportId:c.origin.reportId,sessionId:"original",applicationId:"app-a",bindings:[{id:"n-old",kind:"note",prompt:old.prompt,origin:{...oldNote.origin,noteVersionId:"n-old"},sessionId:null}],
            weakness:{title:c.origin.weaknessIndex === 0 ? "第一个薄弱点" : "第二个薄弱点",practicePrompt:"补充残留处理"}};
        }
        case "detail": {
          const q=[a,old,b].find(x=>x.id===c.questionVersionId);
          return {question:q,versions:q===b?[b]:[a,old],notes:q===b?[]:notes,records:q===b?[]:[history],revision:writes.length};
        }
        case "save_note": writes.push(c); notes.unshift({...newNote,id:"saved-"+writes.length,body:c.body,questionVersionId:c.questionVersionId,origin:c.origin,link:c.link}); return {};
        case "mark_studied": writes.push(c); return {};
        default: throw Error("未定义的合成操作 " + c.action);
      }
    }};
  }, historicalLink);
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[]);});
  await page.goto(address+"/knowledge-test");
  await page.getByRole("heading",{name:"新版题干甲"}).waitFor();
  return page;
}

test("简历自测只展开当前版本原文，按技能找到题目，切题收起答案并保留笔记草稿", async t => {
  const page = await setup(t);
  const select = page.getByLabel("按简历复习");
  const note = page.getByRole("textbox", {name:"个人笔记"});
  await note.fill("保留草稿");
  await page.getByLabel("先答后看").check();
  assert.equal(await page.getByText("合成简答").count(), 0);
  await page.getByRole("button", {name:"查看答案"}).click();
  await page.getByText("合成简答", {exact:true}).waitFor();
  await select.selectOption("one");
  const review = page.getByRole("region", {name:"简历自测"});
  assert.doesNotMatch(await review.textContent(), /旧项目|家属姓名|本人号码|无匹配技能|还没有作答/);
  assert.equal(await review.getByText(/负责下单/).isVisible(), false);
  await review.getByText(/合成电商/).click();
  await review.getByText(/负责下单.*合成成果/s).waitFor();
  await review.getByText(/合成公司/).click();
  await review.getByText("维护索引").waitFor();
  await review.getByText("项目难点是什么？").click();
  await review.getByText("处理重复请求").waitFor();
  await review.getByRole("button", {name:"搜题 · Redis"}).click();
  await page.getByRole("heading", {name:"另一道题乙"}).waitFor();
  assert.equal(await page.getByText("合成简答").count(), 0);
  assert.equal(await page.locator(".knowledge-questions button").count(), 1);
  await review.getByRole("button", {name:"搜题 · 网络"}).click();
  await page.getByRole("heading", {name:"新版题干甲"}).waitFor();
  assert.equal(await note.inputValue(), "保留草稿");
  await select.selectOption("two");
  assert.doesNotMatch(await review.textContent(), /合成电商|处理重复请求/);
  assert.deepEqual(await page.evaluate(() => window.commands), [{action:"list"}, ...["q-current","q-other","q-current"]
    .map(questionVersionId => ({action:"detail",questionVersionId}))]);
});

test("简历相关题可连续自测，切题收起答案，换档清除原档案的筛选", async t => {
  const page=await setup(t);
  const select=page.getByLabel("按简历复习");
  await select.selectOption("one");
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("连练相关题（2）").click();
  assert.equal(await page.getByLabel("先答后看").isChecked(),true);
  assert.equal(await button("上一题").isDisabled(),true);
  await button("查看答案").click();
  await page.getByText("合成简答",{exact:true}).waitFor();
  await button("下一题").click();
  await page.getByRole("heading",{name:"另一道题乙"}).waitFor();
  assert.equal(await page.getByText("合成简答").count(),0);
  assert.equal(await button("下一题").isDisabled(),true);
  await button("上一题").click();
  await page.getByRole("heading",{name:"新版题干甲"}).waitFor();
  await select.selectOption("two");
  assert.equal(await page.getByLabel("查找题目").inputValue(),"");
  assert.equal(await button("连练相关题（2）").count(),0);
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>!["list","detail"].includes(c.action))),[]);
});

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
  await page.getByRole("region",{name:"定向学习来源"}).getByRole("button",{name:"原报告 · 练习建议 2"}).click();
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

const first = {questionVersionId:"q-current", reportId:"report-01", weaknessIndex:0};
const second = {...first, weaknessIndex:1};
async function openOrigin(page, origin) {
  await page.evaluate(value => window.openKnowledgeOrigin(value), origin);
  const region = page.getByRole("region",{name:"定向学习来源"});
  if (origin?.reportId) {
    await page.waitForFunction(expected=>Object.entries(expected).every(([key,value])=>window.resolvedOrigin?.[key]===value), origin);
    await region.getByText(origin.weaknessIndex === 0 ? "第一个薄弱点" : "第二个薄弱点",{exact:true}).waitFor();
    await page.waitForFunction(() => !document.querySelector("fieldset").disabled && document.querySelector("fieldset select").value === "app-a");
  } else {
    await region.waitFor({state:"hidden"});
  }
}

for (const [scope, from, to] of [
  ["薄弱点",first,second],
  ["同一薄弱点的更正",{...first,correctionId:"fix-one"},{...first,correctionId:"fix-two"}],
  ["同题历史笔记",{...first,noteVersionId:"n-new"},{...first,noteVersionId:"n-old"}],
]) {
  test("同报告同题切换"+scope+"后保存到所见来源，原草稿和面试轮次可找回", async t => {
    const page=await setup(t);
    await openOrigin(page,from);
    const note=page.getByRole("textbox",{name:"个人笔记"});
    await page.getByLabel("真实面试轮次").selectOption("round-a");
    await note.fill("原来源的草稿");
    await openOrigin(page,to);
    await note.fill("新来源所写");
    await page.getByRole("button",{name:"保存笔记",exact:true}).click();
    await page.waitForFunction(()=>window.writes.length===1);
    const saved=await page.evaluate(()=>window.writes[0]);
    assert.deepEqual(saved.origin,{correctionId:null,noteVersionId:null,...to});
    assert.deepEqual(saved.link,{applicationId:"app-a",sessionId:"original"});
    await page.locator(".knowledge-drafts").getByRole("button").click();
    assert.equal(await note.inputValue(),"原来源的草稿");
    assert.equal(await page.getByLabel("真实面试轮次").inputValue(),"round-a");
    // 同题只有一条笔记版本链，另一份草稿需先核对已保存的新版。
    await page.getByRole("button",{name:"已核对，保留我的草稿"}).click();
    await page.getByRole("button",{name:"保存笔记",exact:true}).click();
    await page.waitForFunction(()=>window.writes.length===2);
    const resumed=await page.evaluate(()=>window.writes[1]);
    assert.deepEqual(resumed.origin,{correctionId:null,noteVersionId:null,...from});
    assert.equal(resumed.previousVersionId,"saved-1");
    assert.equal(resumed.link.interviewId,"round-a");
  });
}

test("独立学习草稿的申请和场次不会带入报告，结束定向学习后可续写",async t=>{
  const page=await setup(t);
  const note=page.getByRole("textbox",{name:"个人笔记"});
  await page.getByLabel("申请",{exact:true}).selectOption("app-b");
  await page.getByLabel("练习或模拟场次").selectOption("sid-b");
  await note.fill("独立草稿");
  await page.evaluate(value=>window.openKnowledgeOrigin(value),first);
  await page.getByText("第一个薄弱点",{exact:true}).waitFor();
  await page.getByRole("button",{name:"记为已学习"}).click();
  await page.waitForFunction(()=>window.writes.length===1);
  const studied=await page.evaluate(()=>window.writes[0]);
  assert.deepEqual(studied.link,{applicationId:"app-a",sessionId:"original"});
  assert.equal(studied.origin.weaknessIndex,0);
  await page.getByRole("button",{name:"结束定向学习"}).click();
  assert.equal(await note.inputValue(),"独立草稿");
  await page.getByRole("button",{name:"保存笔记",exact:true}).click();
  await page.waitForFunction(()=>window.writes.length===2);
  const saved=await page.evaluate(()=>window.writes[1]);
  assert.equal(saved.origin.reportId,null);
  assert.deepEqual(saved.link,{applicationId:"app-b",sessionId:"sid-b"});
});

test("报告场次仍在读取时暂缓编辑，首次写入带上已确认的业务关联",async t=>{
  const page=await setup(t);
  await page.evaluate(value=>{window.holdSource=true;window.openKnowledgeOrigin(value);},first);
  await page.waitForFunction(()=>!!window.resumeSource);
  const note=page.getByRole("textbox",{name:"个人笔记"});
  assert.equal(await note.isDisabled(),true);
  await page.evaluate(()=>window.resumeSource());
  await page.getByText("第一个薄弱点",{exact:true}).waitFor();
  await note.fill("源场次加载完毕");
  await page.getByRole("button",{name:"保存笔记",exact:true}).click();
  await page.waitForFunction(()=>window.writes.length===1);
  assert.deepEqual(await page.evaluate(()=>window.writes[0].link),{applicationId:"app-a",sessionId:"original"});
});

test("定向来源读取失败后，迟到的题目详情保留原地重试入口",async t=>{
  const page=await setup(t);
  await page.evaluate(value=>{
    const host=window.__TAURI_INTERNALS__, original=host.invoke;
    let firstRead=true;
    host.invoke=async(name,args)=>{
      const c=args.request.command;
      if(c.action==="source" && firstRead) { firstRead=false; throw {code:"TEST",message:"合成来源暂时不可读"}; }
      if(c.action==="detail" && c.questionVersionId==="q-other" && !window.releaseDetail) await new Promise(r=>{window.releaseDetail=r;});
      return original(name,args);
    };
    window.openKnowledgeOrigin(value);
  },{...second,questionVersionId:"q-other"});
  await page.getByText("合成来源暂时不可读",{exact:false}).waitFor();
  await page.waitForFunction(()=>!!window.releaseDetail);
  await page.evaluate(()=>window.releaseDetail());
  await page.getByRole("heading",{name:"另一道题乙"}).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"个人笔记"}).isDisabled(),true);
  await page.getByRole("button",{name:"重新读取来源"}).click();
  await page.getByRole("textbox",{name:"个人笔记"}).fill("重试保留定向来源");
  await page.getByRole("button",{name:"保存笔记",exact:true}).click();
  await page.waitForFunction(()=>window.writes.length===1);
  const saved=await page.evaluate(()=>window.writes[0]);
  assert.deepEqual(saved.link,{applicationId:"app-a",sessionId:"original"});
  assert.equal(saved.origin.weaknessIndex,1);
});

test("侧栏返回同一薄弱点时出现刚保存的复练并可直接打开",async t=>{
  const page=await setup(t);
  await openOrigin(page,second);
  await page.getByText("已关联资料（1）",{exact:true}).waitFor();
  await page.evaluate(()=>window.showKnowledge(false));
  await page.evaluate(()=>{
    const host=window.__TAURI_INTERNALS__,original=host.invoke;
    host.invoke=async(name,args)=>{
      const result=await original(name,args);
      if(args.request.command.action==="source") result.bindings.push({...result.bindings[0],id:"just-created",kind:"practice",sessionId:"new-session"});
      return result;
    };
    window.showKnowledge(true);
  });
  await page.getByText("已关联资料（2）",{exact:true}).click();
  await page.getByRole("button",{name:"查看这次复练"}).click();
  assert.equal(await page.evaluate(()=>window.session),"new-session");
});

const originalLink = {applicationId:"app-a",interviewId:"round-a",sessionId:"original"};
const practiceLink = {...originalLink,sessionId:"practice-01"};
const otherLink = {applicationId:"app-b",sessionId:"sid-b"};
for (const [name, report, prior, chosen, expected] of [
  ["独立学习沿用旧轮次",{},originalLink,null,originalLink],
  ["独立学习保留主动换档",{},originalLink,otherLink,otherLink],
  ["同报告补全场次并保留旧轮次",first,{...originalLink,sessionId:null},null,originalLink],
  ["同薄弱点保留原复练场次",second,practiceLink,null,practiceLink],
  ["不同薄弱点的复练场次沿用当前报告",first,practiceLink,null,{applicationId:"app-a",sessionId:"original"}],
]) {
  test("历史笔记作底稿："+name,async t=>{
    const page=await setup(t,prior);
    await openOrigin(page,{questionVersionId:"q-current",...report,noteVersionId:"n-old"});
    if(chosen) {
      await page.getByLabel("申请",{exact:true}).selectOption(chosen.applicationId);
      await page.getByLabel("练习或模拟场次").selectOption(chosen.sessionId);
    }
    await page.getByRole("button",{name:"以此历史笔记为底稿"}).click();
    const visible = await page.locator("fieldset select").evaluateAll(fields => fields.map(f => f.value));
    await page.getByRole("button",{name:"保存笔记",exact:true}).click();
    await page.waitForFunction(()=>window.writes.length===1);
    const saved=await page.evaluate(()=>window.writes[0]);
    assert.deepEqual(saved.link,expected);
    assert.deepEqual(visible,[expected.applicationId, expected.interviewId ?? "", expected.sessionId]);
    assert.equal(saved.body,"当时笔记原文");
    assert.equal(saved.origin.noteVersionId,"n-old");
    assert.equal(saved.origin.weaknessIndex,report.weaknessIndex ?? null);
  });
}
