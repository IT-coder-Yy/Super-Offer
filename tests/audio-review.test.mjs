import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {chromium} from "playwright-core";
import {createServer} from "vite";
import react from "@vitejs/plugin-react";

let server, browser, address;
before(async () => {
  server = await createServer({configFile:false, envFile:false, publicDir:false, plugins:[react()], logLevel:"error",
    cacheDir:resolve(".s0-work/audio-review-vite-cache"), server:{host:"127.0.0.1",port:0,watch:null,hmr:false}});
  await server.listen();
  address = "http://127.0.0.1:" + server.httpServer.address().port;
  if (process.env.SUPER_OFFER_TEST_BROWSER) browser = await chromium.launch({executablePath:process.env.SUPER_OFFER_TEST_BROWSER});
  else { try { browser = await chromium.launch({channel:"msedge"}); } catch { browser = await chromium.launch({channel:"chrome"}); } }
});
after(async () => { await browser?.close(); await server?.close(); });

async function setup(t, mode = "") {
  const context = await browser.newContext();
  const errors = [], external = [];
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === address) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(mode => {
    const date = "2026-12-01T11:00:00Z";
    const fixture = window.reviewFixture = {views:0, versionReads:[], writes:[], sessionRows:[], failNextView:false, holdSave:false};
    const profile = {id:"profile-a",profileId:"profile",createdAt:date,data:{basic:{},education:[],experience:[],projects:[],
      skills:{},certificates:[],intentions:{},answers:[],resumeAssetId:null}};
    const state = {datasetId:"fixture",schemaVersion:4,revision:0,reminders:[],profiles:[{id:"profile",name:"合成档案",currentVersionId:profile.id,versions:[profile]}],
      events:[],interviews:[],providers:[],tasks:[],assets:[],
      applications:["a","b"].map(id=>({id,jobSnapshotId:"job-"+id,profileVersionId:id==="a"?"profile-a":null,stage:"saved",notes:"",nextAction:"",createdAt:date,updatedAt:date})),
      jobs:["a","b"].map(id=>({id:"job-"+id,data:{company:"合成公司"+id,title:"研发",batch:"合成批次",channel:"",jd:""}}))};
    const callbacks = new Map();
    let callbackId = 0;
    const job = {id:"audio-1",kind:"manual",revision:3,status:mode==="poll"?"running":mode==="audio"?"partial":"ready",media:null,parts:[],title:"合成记录",
      link:{},coverageNote:"手工记录",error:null,currentTranscriptVersionId:"v3"};
    if (mode === "audio") {
      Object.assign(job, {kind:"file",media:{sampleRate:16000,channels:1,extension:"wav",frames:800000},
        waveform:[0,40,255,64,37],parts:[
          {id:"first",startFrame:0,frames:480000,status:"completed",body:"前半段"},
          {id:"second",startFrame:480000,frames:320000,status:"failed",error:"待重新转写"},
        ]});
    }
    const other = {...job,id:"audio-2",title:"另一个稿件",currentTranscriptVersionId:null};
    const texts=["未出报告的第一版","曾被引用的第二版","当前第三版正文"];
    const versions=texts.map((text,i)=>({id:"v"+(i+1),parentId:i?"v"+i:null,jobId:job.id,createdAt:date,corrected:true,
      link:{},parts:[],coverageNote:"手工记录",segments:[{id:"line",speaker:"本人",source:"user_recollection",text}]}));
    const report={id:"review",createdAt:date,transcriptVersionId:"v2",taskId:"fixed",corrected:true,
      points:[{kind:"practice",segmentId:"line",quote:"曾被引用",text:"合成建议"}]};
    const view = () => ({job:structuredClone(job),current:structuredClone(versions.at(-1)),versions:versions.map(({id})=>({id})),reviews:[report]});
    const q={id:"q1",questionId:"cs-01",group:"408",tag:"网络",prompt:"合成练习题",answer:"合成简答",followUp:"追问",followUpAnswer:"解答",
      pitfall:"误区",scope:"受控",sourceTitle:"合成出处",sourceUrl:"https://example.org/reference",reviewedOn:"2026-12-01"};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
    window.__TAURI_INTERNALS__={
      transformCallback(fn){callbacks.set(++callbackId,fn);return callbackId;},
      async invoke(name,args){
        if(name==="plugin:event|listen") return args.handler;
        if(name==="plugin:event|unlisten") return;
        const {kind,command:c}=args.request;
        if(kind==="snapshot") return structuredClone({state,activity:{},providerStatus:[],dataDirectory:"合成目录"});
        if(kind==="browser" && c.kind==="status") return {state:{results:[],status:"disconnected"},history:[],run:null};
        if(kind==="source" && c.kind==="list") return {versions:[],limits:{files:10,fileBytes:1000,totalBytes:10000,encoding:"UTF-8"}};
        if(kind==="knowledge" && c.action==="list") return {questions:[q],sessions:[],revision:state.revision};
        if(kind==="knowledge" && c.action==="detail") return {question:q,versions:[q],notes:[],records:[],revision:state.revision};
        if(kind==="interview" && c.kind==="list") return structuredClone(fixture.sessionRows);
        if(kind==="interview" && c.kind==="create") {
          fixture.created = c; state.revision++;
          const session={...c,id:"new-session",revision:1,createdAt:date,updatedAt:date,status:"ready",draft:"",turns:[],reportIds:[],
            finished:false,partial:"",error:null,pending:null,provider:null,reportCorrections:[]};
          fixture.sessionRows.push({...session,turns:0});
          fixture.sessionView={session,reports:[],reportEvidence:{}};
          return structuredClone(fixture.sessionView);
        }
        if(kind==="interview" && c.kind==="get") return structuredClone(fixture.sessionView);
        if(kind!=="audio") throw Error("意外的合成 IPC "+kind);
        switch(c.kind) {
          case "list": return structuredClone([job,other]);
          case "view":
            if(c.jobId===other.id) return {job:structuredClone(other),current:null,versions:[],reviews:[]};
            fixture.views++;
            if(fixture.failNextView){fixture.failNextView=false;job.status="completed";job.revision++;throw {code:"TEST",message:"本次合成读取失败"};}
            return view();
          case "version": {
            fixture.versionReads.push([c.jobId,c.versionId]);
            if(fixture.failHistory){fixture.failHistory=false;throw {code:"TEST",message:"合成历史读取失败"};}
            if(c.jobId!==job.id) throw Error("错误的旧稿归属");
            return structuredClone(versions.find(v=>v.id===c.versionId));
          }
          case "link": fixture.writes.push(c);job.link=c.link;job.revision++;return view();
          case "correct": {
            fixture.writes.push(c);
            if(fixture.holdSave) await new Promise(resolve=>{fixture.finishSave=resolve;});
            job.currentTranscriptVersionId="v4";job.revision++;
            versions.push({...versions.at(-1),id:"v4",parentId:"v3",segments:c.segments});
            return view();
          }
          case "voice_list": return [];
          default: throw Error("意外的合成音频操作 "+c.kind);
        }
      }
    };
  },mode);
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);assert.deepEqual(external,[]);});
  await page.goto(address,{waitUntil:"domcontentloaded"});
  const nav=page.getByRole("navigation");
  await nav.getByRole("button",{name:"转写与复盘",exact:true}).click();
  const panel=page.getByRole("region",{name:"音频与复盘"});
  const choose=async()=>{await panel.getByLabel("稿件",{exact:true}).selectOption("audio-1");await panel.getByRole("heading",{name:"合成记录"}).waitFor();};
  return {page,nav,panel,choose};
}

test("真实波形按帧定位区段，定位不自动发送音频，无服务时保留失败区段", async t => {
  const {panel,choose}=await setup(t,"audio");
  await choose();
  const bars=panel.getByRole("img",{name:"本地音频相对音量"}).locator("rect");
  assert.equal(await bars.count(),5);
  assert.equal(await bars.first().getAttribute("height"),"2");
  assert.equal(await bars.nth(2).getAttribute("height"),"90");
  await panel.getByRole("button",{name:/第 2 区段 · 30.00–50.00/}).click();
  assert.equal(await panel.getByLabel("当前转写区段").inputValue(),"1");
  assert.equal(await panel.getByRole("button",{name:"仅转写此段"}).isDisabled(),true);
  assert.equal(await bars.last().getAttribute("fill"),"var(--accent)");
  await panel.getByRole("button",{name:"上一区段"}).click();
  await panel.getByText("服务返回的文字",{exact:true}).click();
  await panel.getByText("前半段",{exact:true}).waitFor();
});

test("16 文件复盘遇到一次状态读取失败后自行显示后台完成",async t=>{
  const {page,panel,choose}=await setup(t,"poll");
  await choose();
  await page.evaluate(()=>{window.reviewFixture.failNextView=true;});
  await panel.getByText("本次合成读取失败",{exact:false}).waitFor();
  await panel.getByText("已完成",{exact:true}).waitFor();
  assert.equal(await panel.getByRole("button",{name:"停止任务"}).count(),0);
});

test("17 保存稿本期间锁住文字、说话人、来源和段落操作",async t=>{
  const {page,panel,choose}=await setup(t);
  await choose();
  assert.equal(await panel.locator(".audio-record .section-title small").innerText(),"手工记录");
  await panel.getByRole("button",{name:"校正文字与说话人"}).click();
  await panel.getByRole("textbox",{name:"文字",exact:true}).fill("提交时的校正稿");
  await page.evaluate(()=>{window.reviewFixture.holdSave=true;});
  await panel.getByRole("button",{name:"保存为新版本"}).click();
  await page.waitForFunction(()=>!!window.reviewFixture.finishSave);
  for(const name of ["文字","说话人","来源"]) assert.equal(await panel.getByLabel(name,{exact:true}).isDisabled(),true);
  for(const name of ["移除此段","补充一段","在光标处拆段"]) assert.equal(await panel.getByRole("button",{name}).isDisabled(),true);
  await page.evaluate(()=>window.reviewFixture.finishSave());
  await panel.getByText("提交时的校正稿",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.reviewFixture.writes.length),1);
});

test("同一段有两人说话可在光标处拆段，保留原话和来源，后半段不猜说话人",async t=>{
  const {page,panel,choose}=await setup(t);
  await choose();
  await panel.getByRole("button",{name:"校正文字与说话人"}).click();
  const editor=panel.getByLabel("文字",{exact:true});
  await editor.fill("锁。还没有测。");
  await editor.press("Home");
  const split=panel.getByRole("button",{name:"在光标处拆段"});
  assert.equal(await split.isDisabled(),true);
  await editor.press("ArrowRight");
  await editor.press("ArrowRight");
  await split.click();
  assert.equal(await panel.getByLabel("说话人").last().inputValue(),"未知");
  await panel.getByLabel("说话人").last().fill("候选人");
  await panel.getByRole("button",{name:"保存为新版本"}).click();
  await panel.getByText("还没有测。",{exact:true}).waitFor();
  const segments=await page.evaluate(()=>window.reviewFixture.writes[0].segments);
  assert.deepEqual(segments.map(s=>[s.speaker,s.text,s.source]),
    [["本人","锁。","user_recollection"],["候选人","还没有测。","user_recollection"]]);
  assert.notEqual(segments[0].id,segments[1].id);
});

test("13、18 可查看没有报告的旧稿，报告引文按需读取固定版，失败可重试",async t=>{
  const {page,panel,choose}=await setup(t);
  await choose();
  assert.deepEqual(await page.evaluate(()=>window.reviewFixture.versionReads),[]);
  await page.evaluate(()=>{window.reviewFixture.failHistory=true;});
  await panel.getByLabel("历史稿本").selectOption("v1");
  await panel.getByRole("button",{name:"重读该稿本"}).click();
  await panel.getByText("未出报告的第一版",{exact:true}).waitFor();
  await panel.getByText("查看引文“曾被引用”",{exact:true}).click();
  const report=panel.getByRole("article");
  await report.getByText("曾被引用的第二版",{exact:true}).waitFor();
  await report.getByText("本报告引用的稿本及原文",{exact:true}).click();
  await report.getByText("v2",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.reviewFixture.versionReads),[["audio-1","v1"],["audio-1","v1"],["audio-1","v2"]]);
});

test("24 业务关联单独变更后可保存或放弃，切稿不会覆盖未保存修改",async t=>{
  const {page,panel,choose}=await setup(t);
  await choose();
  await panel.getByText("业务关联",{exact:true}).click();
  const app=panel.getByLabel("申请",{exact:true}), select=panel.getByLabel("稿件",{exact:true});
  await app.selectOption("b");
  assert.equal(await select.isDisabled(),true);
  await panel.getByRole("button",{name:"放弃关联修改"}).click();
  assert.equal(await app.inputValue(),"");
  assert.equal(await select.isEnabled(),true);
  await app.selectOption("a");
  await panel.getByRole("button",{name:"保存关联"}).click();
  await select.selectOption("audio-2");await select.selectOption("audio-1");
  await panel.getByText("业务关联",{exact:true}).click();
  assert.equal(await app.inputValue(),"a");
  assert.deepEqual(await page.evaluate(()=>window.reviewFixture.writes.map(c=>[c.kind,c.link.applicationId])),[["link","a"]]);
});

test("28 独立题库复练预选申请且可改选，19 返回复盘即可关联刚建立的场次",async t=>{
  const {page,nav,panel}=await setup(t);
  await nav.getByRole("button",{name:"题库与笔记",exact:true}).click();
  const learning=page.getByRole("article",{name:"题目与个人笔记"});
  await learning.getByLabel("申请",{exact:true}).selectOption("a");
  await page.getByRole("button",{name:"练这道题",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const app=dialog.getByLabel("关联申请（可选）");
  assert.equal(await app.inputValue(),"a");
  assert.equal(await dialog.getByLabel("档案固定版本（可选）").inputValue(),"profile-a");
  await app.selectOption("b");
  assert.equal(await dialog.getByLabel("档案固定版本（可选）").inputValue(),"");
  await dialog.getByRole("button",{name:"保存场次"}).click();
  await page.waitForFunction(()=>!!window.reviewFixture.created);
  const saved=await page.evaluate(()=>window.reviewFixture.created);
  assert.equal(saved.applicationId,"b");assert.equal(saved.jobSnapshotId,"job-b");assert.equal(saved.profileVersionId,null);
  await nav.getByRole("button",{name:"转写与复盘",exact:true}).click();
  await panel.getByRole("button",{name:"新建手工记录"}).click();
  await panel.getByLabel("练习或模拟场次").selectOption("new-session");
  assert.equal(await panel.getByLabel("练习或模拟场次").inputValue(),"new-session");
});
