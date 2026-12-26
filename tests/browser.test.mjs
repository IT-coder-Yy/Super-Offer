import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { BrowserConnection } from "../browser/engine.mjs";
import { inferMappings, readValue } from "../browser/mapping.mjs";
import { fixture, profile } from "./browser-fixture.mjs";
import { FIELD_GROUPS, writeField } from "../src/profile-fields.ts";

test("公开地址只保留快手数字岗位路由，不外显查询和敏感片段", () => {
  const base = "https://zhaopin.kuaishou.cn/recruit/e/";
  const route = "#/official/trainee/job-info/33086";
  const connection = new BrowserConnection();
  for (const [url, expected] of [
    [base + route, base + route],
    [base + "?tracking=private-token" + route, base + route],
    [base + route + "?token=private-token&account=private-account", base + route],
    [base + "#access_token=private-token", base],
    [base + "#/official/trainee/account/private-account", base],
    [base + route + "/private-account", base],
    [base + route + "&token=private-token", base],
    [base + route + "#private-token", base],
    [base + route + "%3Ftoken=private-token", base],
    ["https://zhaopin.kuaishou.cn/account/" + route, "https://zhaopin.kuaishou.cn/account/"],
    [base.replace(".cn", ".cn.example.invalid") + route, base.replace(".cn", ".cn.example.invalid")],
    [base.replace("https:", "http:") + route, base.replace("https:", "http:")],
    [base.replace(".cn", ".cn:8443") + route, base.replace(".cn", ".cn:8443")],
    ["https://example.invalid/app?token=private-token" + route, "https://example.invalid/app"],
    ["invalid URL", ""],
  ]) {
    connection.page = { url: () => url };
    assert.equal(connection.state().url, expected);
    connection.record({ fieldId: "address", label: "地址", status: "pending", actual: "", reason: "" });
    assert.equal(connection.state().results.at(-1).url, expected);
  }
});

test("连接失败保留发生阶段并隐藏调试地址", async (t) => {
  const connection = new BrowserConnection();
  let failure, elapsed = 0, now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(chromium, "connectOverCDP", async (channel, options) => {
    assert.equal(channel, "msedge");
    assert.equal(options.noDefaults, true);
    now += elapsed;
    throw failure;
  });
  for (const [name, log, duration, code] of [
    ["Error", "DevToolsActivePort file not found at", 10, "BROWSER_AUTH_REQUIRED"],
    ["TimeoutError", "<ws connecting>", 90_000, "BROWSER_CONNECT_TIMEOUT"],
    ["Error", "Could not connect to msedge", 90_001, "BROWSER_CONNECT_TIMEOUT"],
    ["TimeoutError", "<ws connected>", 90_000, "BROWSER_ATTACH_FAILED"],
    ["Error", "<ws error>", 30, "BROWSER_CONNECT_FAILED"],
  ]) {
    elapsed = duration;
    failure = Object.assign(new Error(`${log} private-endpoint-for-test`), { name });
    await assert.rejects(connection.connect("msedge"), (error) =>
      error.code === code && !error.message.includes("private-endpoint-for-test"),
    );
    assert.equal(connection.state().connected, false);
  }
});

test("登录中断保留进度，验证码不能由草稿写入", async (t) => {
  const { page, connection } = await setup(t);
  await page
    .locator("#name")
    .evaluate((el) =>
      el.parentElement.insertAdjacentHTML(
        "beforebegin",
        '<label>密码<input type="password" id="password"></label>',
      ),
    );
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.match(connection.message, /本人.*登录/);
  await page.locator("#password").evaluate((el) => el.parentElement.remove());
  await page
    .locator("#name")
    .evaluate((el) =>
      el.parentElement.insertAdjacentHTML(
        "beforebegin",
        '<label>验证码<input id="captcha"></label>',
      ),
    );
  const field = (await connection.inspect(true)).find((f) => f.label === "验证码");
  await connection.applyDraft(field.id, "123456", field.fieldToken);
  assert.equal(await page.locator("#captcha").inputValue(), "");
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("本人在网站处理")),
  );
});
test("未读取的嵌入表单明确列待办并继续本页其它字段", async (t) => {
  const { page, connection } = await setup(t);
  await page
    .locator("form")
    .evaluate((el) =>
      el.insertAdjacentHTML(
        "afterbegin",
        '<iframe title="受控嵌入表单" srcdoc="<input>"></iframe>',
      ),
    );
  await connection.fill("full", true);
  await connection.job;
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.ok(
    connection.state().results.some((x) => x.fieldId === "embedded-frames"),
  );
  assert.equal(page.url(), server.url + "/");
});
let browser, server;
before(async () => {
  const executablePath = process.env.SUPER_OFFER_TEST_BROWSER;
  let selected = "SUPER_OFFER_TEST_BROWSER";
  if (executablePath) {
    browser = await chromium.launch({ executablePath, headless: true });
  } else {
    const failures = [];
    for (const channel of ["msedge", "chrome"]) {
      try {
        browser = await chromium.launch({ channel, headless: true });
        selected = channel;
        break;
      } catch (error) {
        failures.push(`${channel}: ${error.message.split("\n")[0]}`);
      }
    }
    if (!browser)
      throw new Error(
        "无法启动已安装的 Edge/Chrome；请通过 SUPER_OFFER_TEST_BROWSER 指定受控测试用 Chromium 可执行文件。\n" +
          failures.join("\n"),
      );
  }
  console.info(`受控浏览器：${selected} ${browser.version()}`);
  browser.setMaxListeners(100);
  server = await fixture();
});
after(async () => {
  await browser?.close();
  await server?.close();
});
async function setup(t, selected = profile(), route = "", origin = server.url, startCollapsed = false) {
  const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    }),
    page = await context.newPage();
  await page.goto(origin + route);
  const events = [],
    connection = new BrowserConnection((e) => events.push(e));
  connection.attach(browser);
  const targets = await connection.listTargets();
  const target = targets.find((x) => connection.targets.get(x.id) === page);
  await connection.select({
    targetId: target.id,
    runId: crypto.randomUUID(),
    profile: selected,
    profiles: [{ id: selected.id, name: selected.name }],
    autoAdvance: false,
    startCollapsed,
  });
  t.after(async () => {
    await connection.detach();
    await context.close();
  });
  return { context, page, connection, events };
}
async function fill(connection, mode = "full") {
  await connection.fill(mode);
  await connection.job;
  return connection.state();
}
test("岗位申请识别带选填标记的邮箱和自我介绍，保留联系人、开放问题与授权框", async t => {
  const selected = profile();
  selected.data.basic.email = "sample@example.invalid";
  selected.data.selfEvaluation = { text: "用重复消息验证订单幂等性" };
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    form.innerHTML = '<label>邮箱（选填）<input type="email"></label>' +
      '<label>自我介绍 (选填)<textarea></textarea></label>' +
      '<label>推荐人邮箱（选填）<input type="email" autocomplete="email"></label>' +
      '<label>想让我们知道的<textarea></textarea></label>' +
      '<label>我同意提供资料<input type="checkbox"></label>';
  });
  await fill(connection);
  assert.deepEqual(await page.locator("form").first().locator("input,textarea")
    .evaluateAll(nodes => nodes.map(n => n.type === "checkbox" ? n.checked : n.value)),
    ["sample@example.invalid", selected.data.selfEvaluation.text, "", "", false]);
});

test("列表式网申只用同一行唯一可见标题与控件，不猜复合项或代填联系人、授权", async t => {
  const selected = profile();
  selected.data.basic.email = "sample@example.invalid";
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    const row = (title, input) => '<ul><li class="text">' + title + '</li><li class="redstar">*</li>' +
      '<li class="input"><div>' + input + '</div></li><li>提示</li></ul>';
    form.innerHTML = row("Email", "<input>") + row("毕业院校", "<input>") +
      row("手机号码", "<input><input>") + row("姓名", '<input aria-label="紧急联系人">') +
      '<fieldset><legend>推荐人</legend>' + row("姓名", "<input>") + '</fieldset>' +
      row("姓名", '<input type="checkbox">') + row('姓名</li><li class="text">手机', "<input>") +
      row("姓名", "<input>").replace('class="text"', 'class="text" hidden');
  });
  await fill(connection);
  assert.deepEqual(await page.locator("form").first().locator("input")
    .evaluateAll(nodes => nodes.map(n => n.type === "checkbox" ? n.checked : n.value)),
    ["sample@example.invalid", selected.data.education[0].school, "", "", "", "", false, "", ""]);
});

test("列表行保留联系人提示，多个输入区或组合框不借用行标题", async t => {
  const selected = profile();
  selected.data.family = [{ name: "家属甲" }];
  selected.data.education[0].advisor = "导师甲";
  selected.data.basic.emergencyName = "紧急联系人甲";
  const { page, connection } = await setup(t, selected);
  const row = (title, ...inputs) => `<ul><li class="text">${title}</li>` +
    inputs.map(input => `<li class="input">${input}</li>`).join("") + "</ul>";
  const rows = [
    [row("姓名", '<input name="person" placeholder="紧急联系人姓名">'), ""],
    [row("邮箱", '<input type="email" placeholder="推荐人邮箱" autocomplete="email">'), ""],
    [row("手机号", '<input type="tel">', '<div role="combobox">手机地区</div>'), ""],
    [row("手机号", '<input type="tel">', "手机地区"), ""],
    [row("电话", '<input><div role="combobox">区号</div>'), ""],
    [row("姓名", "<ul><li><input></li></ul>"), ""],
    [row("姓名", '<input aria-label="姓名" aria-labelledby="who"><span id="who" hidden>证明人</span>'), ""],
    [row("推荐人姓名", "<label>姓名<input></label>"), ""],
    [row("Email", '<input placeholder="Referrer email">'), ""],
    [row("姓名", '<input name="referrer_name" autocomplete="name">'), ""],
    [row("姓名", '<input id="recommenderName">'), ""],
    ['<label>姓名<input placeholder="紧急联系人姓名"></label>', ""],
    ['<input aria-label="Email" name="referrer.email" autocomplete="email">', ""],
    [row("姓名", '<input title="推荐人姓名">'), ""],
    [row("姓名", '<input placeholder="导师姓名">'), ""],
    [row("姓名", '<input placeholder="内推人姓名">'), ""],
    [row("姓名", '<input name="supervisorName" autocomplete="name">'), ""],
    [row("姓名", '<input id="referralName">'), ""],
    [row("手机", '<input name="emergencyPhone" autocomplete="tel">'), ""],
    [row("姓名", '<input aria-placeholder="导师姓名">'), ""],
    [row("姓名", "<input>").replace("<ul>", '<ul aria-label="紧急联系人">'), ""],
    [row("姓名", '<input placeholder="班主任姓名">'), ""],
    ['<fieldset><legend>基本信息</legend>' + row("姓名", '<input placeholder="紧急联系人姓名">') + "</fieldset>", ""],
    [row("姓名", '<input aria-describedby="note who2"><span id="note">必填</span><span hidden id="who2">紧急联系人姓名</span>'), ""],
    [row("邮箱", '<input aria-describedby="ref"><span id="ref">请填写推荐人邮箱</span>'), ""],
    ['<fieldset aria-label="基本信息"><legend>上级</legend>' + row("姓名", "<input>") + "</fieldset>", ""],
    [row("姓名", '<input placeholder="请填写手机号">'), ""],
    [row("姓名", '<input aria-label="姓名" placeholder="手机号">'), ""],
    [row("姓名", '<input placeholder="手机号（必填）">'), ""],
    [row("姓名", '<input><span>必填</span><span>请填写手机号码</span>'), ""],
    [row("姓名", '<input placeholder="请输入手机号码，如 138xxxx">'), ""],
    [row("姓名", '<input aria-placeholder="电子邮箱">'), ""],
    [row("姓名", '<input aria-description="请填写手机号码">'), ""],
    [row("姓名", '<input aria-describedby="phoneHelp">') + '<span hidden id="phoneHelp">请填写手机号码</span>', ""],
    [row("手机", '<input placeholder="请输入" title="电子邮箱">'), ""],
    [row("姓名", '<input name="referrer1Name">'), ""],
    [row("邮箱", '<input name="reference1Email">'), ""],
    [row("邮箱", '<input name="referreremail">'), ""],
    [row("邮箱", '<input name="otp1">'), ""],
    [row("邮箱", '<input><span>请填写推荐人邮箱</span>'), ""],
    [row("邮箱", '<input><span>Referrer</span> <span>Email</span>'), ""],
    [row("邮箱", '<input name="recommendation[1].email">'), ""],
    [row("手机", '<input><span>请填写短信验证码</span>'), ""],
    [row("手机", '<input><span>短信验证</span> <span>码</span>'), ""],
    [row("手机", "<input>").replace("</ul>", '<li class="help">短信验证码</li></ul>'), ""],
    ['<div class="el-form-item"><label class="el-form-item__label">邮箱</label>' +
      '<div class="el-form-item__content"><input><small>请填推荐人邮箱</small></div></div>', ""],
    ['<div class="form-group"><input aria-label="姓名"><small>请输入手机号</small></div>', ""],
    ['<div><input aria-label="手机"><small>请填写短信验证码</small></div>', ""],
    [row("姓名", '<input><span role="spinbutton" tabindex="0">2</span>'), ""],
    ['<fieldset><legend>教育经历</legend>' + row("推荐人姓名", '<input aria-label="导师姓名">') + '</fieldset>', ""],
    ['<fieldset><legend>教育经历</legend>' + row("本人姓名", '<input aria-label="导师姓名">') + '</fieldset>', ""],
    ['<fieldset><legend>教育经历</legend>' + row("导师姓名", '<input name="mentorEmail">') + '</fieldset>', ""],
    ['<fieldset><legend>教育经历</legend>' + row("导师姓名", '<input type="email">') + '</fieldset>', ""],
    ['<fieldset><legend>教育经历</legend>' + row("导师姓名", '<input><span>请填本人姓名</span>') + '</fieldset>', ""],
    ['<fieldset><legend>基本信息</legend>' + row("推荐人姓名", '<input aria-label="紧急联系人姓名">') + '</fieldset>', ""],
    [row("姓名", '<input autocomplete="email">'), ""],
    [row("验证码", '<input type="number" aria-label="手机号" autocomplete="tel">'), ""],
    [row("手机", '<input title="短信验证代码">'), ""],
    ['<div class="el-form-item"><label class="el-form-item__label">手机</label>' +
      '<div class="el-form-item__content"><input><span contenteditable>区号</span></div></div>', ""],
    [row("姓名", '<input><div role="textbox" contenteditable>备注</div>'), ""],
    [row("电话", '<input autocomplete="tel"><span contenteditable="plaintext-only">区号</span>'), ""],
    [row("邮箱", '<input><span contenteditable>域名</span>'), ""],
    [row("邮箱", '<input><span contenteditable="false">提示</span><span hidden contenteditable>备注</span>'), selected.data.basic.email],
    [row("手机", '<input placeholder="请输入手机号码" aria-description="请使用本人手机接收验证码">'), selected.data.basic.phone],
    [row("手机", '<input placeholder="请使用本人手机号接收验证码">'), selected.data.basic.phone],
    [row("手机", '<input placeholder="手机号码（用于接收短信验证码）">'), selected.data.basic.phone],
    [row("手机", '<input placeholder="请输入用于接收验证码的手机号">'), selected.data.basic.phone],
    [row("邮箱", '<input><span>用于接收邮件验证码</span>'), selected.data.basic.email],
    ['<label>邮箱<input type="email" placeholder="请输入常用邮箱"></label>', selected.data.basic.email],
    [row("手机", '<input><button type="button">获取验证码</button><span hidden>短信验证码</span>'), selected.data.basic.phone],
    [row("邮箱", '<input placeholder="请输入电子邮箱（选填）">'), selected.data.basic.email],
    [row("姓名", '<input name="person" placeholder="请输入姓名">'), selected.data.basic.name],
    [row("姓名", '<input><span contenteditable="false">说明</span>'), selected.data.basic.name],
    [row("姓名", '<input aria-label="邮箱">'), selected.data.basic.email],
    ['<section data-section="教育经历" data-entry>' + row("导师姓名", "<input>") + "</section>", "导师甲"],
    ['<section data-section="家庭情况" data-entry>' + row("姓名", '<input name="family[0].name">') + "</section>", "家属甲"],
  ];
  await page.locator("form").evaluate((form, html) => {
    form.innerHTML = html;
    form.addEventListener("input", e => e.target.dataset.written = e.target.value);
  }, rows.map(([html]) => html).join(""));
  await fill(connection);
  assert.deepEqual(await page.locator("form input").evaluateAll(inputs => inputs.map(el => el.value)),
    rows.map(([, expected]) => expected));
  // 网站可以收到输入事件后清空字段。需要检查是否曾写入。
  assert.deepEqual(await page.locator("form input").evaluateAll(inputs => inputs.map(el => el.hasAttribute("data-written"))),
    rows.map(([, expected]) => !!expected));
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("普通标题不能掩盖验证码、本人授权和声明，补空与确认草稿也不能绕过", async t => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate(form => {
    const row = (title, attrs) => `<ul><li class="text">${title}</li><li class="input"><input ${attrs}></li></ul>`;
    form.innerHTML = row("邮箱", 'placeholder="邮箱验证码" autocomplete="off"') +
      row("手机号", 'placeholder="请输入短信验证码"') + row("邮箱", 'autocomplete="one-time-code"') +
      row("姓名", 'aria-label="姓名" aria-describedby="confirm"') + '<span hidden id="confirm">本人授权</span>' +
      row("姓名", 'title="签署本人声明"') + row("手机", 'name="smsCode"') +
      '<label>姓名<input aria-description="请本人确认"></label>' +
      '<fieldset><legend>本人同意</legend><label>姓名<input></label></fieldset>' +
      '<label>简历<input type="file" aria-description="请上传本人授权书"></label>' +
      '<fieldset aria-label="推荐人"><label>简历<input type="file"></label></fieldset>' +
      '<label>姓名<input id="own"></label><button type="submit">最终提交</button>';
  });
  for (const mode of ["blank", "full"]) await fill(connection, mode);
  const fields = await connection.inspect(true);
  await connection.applyDraft(fields[2].id, "合成草稿", fields[2].fieldToken);
  assert.deepEqual(await page.locator("form input").evaluateAll(inputs => inputs.map(el => el.value)),
    [...Array(10).fill(""), "合成甲"]);
  assert.deepEqual(fields.filter(f => f.type === "file").map(f => f.resumeUpload), [false, false]);
  assert.ok(fields.slice(0, -1).every(f => !f.path && (f.requiresPersonalAction || f.type === "file")));
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("网申表按模块和行区分本人、家人、联系人以及不同教育经历的学历与学位", async t => {
  const selected = profile();
  selected.data.basic.emergencyPhone = "13700000000";
  selected.data.education[0].academicDegree = "学士";
  selected.data.education[1].degree = "硕士研究生";
  selected.data.education[1].academicDegree = "硕士";
  selected.data.family = [{ name: "成员甲", phone: "13800000001" }, { name: "成员乙", phone: "13800000002" }];
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    const row = (...names) => '<div class="array-group">' + names.map(name =>
      '<div class="el-form-item"><label class="el-form-item__label">' + name +
      '</label><div class="el-form-item__content"><input></div></div>').join("") + '</div>';
    const section = (name, fields) => '<section><div class="section-header"><span class="section-header__title">' +
      name + '</span></div><div class="module-card__body">' + fields + '</div></section>';
    form.innerHTML = section("基本信息", row("姓名", "电话", "紧急联系人电话")) +
      section("家庭情况", row("姓名", "电话").repeat(2)) +
      section("教育经历", row("学校", "学历", "学位").repeat(2)) +
      section("紧急联系人", row("姓名", "电话")) + section("父亲", row("姓名", "电话")) +
      section("家庭情况", "<label>姓名<input></label>");
  });
  const result = await fill(connection);
  assert.deepEqual(await page.locator("form input").evaluateAll(items => items.map(x => x.value)),
    ["合成甲", "13900000000", "13700000000", "成员甲", "13800000001", "成员乙", "13800000002",
      "样本大学", "本科", "学士", "样本研究院", "硕士研究生", "硕士", "", "", "", "", ""]);
  assert.equal(result.pending, 5);
  assert.equal(readValue({basic:{secret:"无关数据"}}, "basic.secret"), null);
});

test("家庭行按已有关系和姓名核对成员，身份冲突或不唯一时不写入", async t => {
  const selected = profile();
  selected.data.family = [
    { relation: "父亲", name: "家长甲", phone: "13800000001" },
    { relation: "母亲", name: "家长乙", phone: "13800000002" },
    { relation: "哥哥", name: "成员丙", phone: "13800000003" },
    { relation: "哥哥", name: "成员丁", phone: "13800000004" },
  ];
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    const row = (relation, name = "") => '<div data-entry><label>关系<input value="' + relation +
      '"></label><label>姓名<input value="' + name + '"></label><label>电话<input></label></div>';
    form.innerHTML = '<section data-section="家庭情况">' + row("母亲") + row("父亲") +
      row("哥哥") + row("母亲", "成员丁") + '</section>';
  });
  const state = await fill(connection, "blank");
  assert.deepEqual(await page.locator("form input").evaluateAll(items => items.map(x => x.value)),
    ["母亲", "家长乙", "13800000002", "父亲", "家长甲", "13800000001", "哥哥", "", "", "母亲", "成员丁", ""]);
  assert.ok(state.pending >= 3);
});

test("关系在行内 fieldset 时，姓名和电话仍属于该行预选的家庭成员", async t => {
  const selected = profile();
  selected.data.family = [
    { relation: "父亲", name: "家长甲", phone: "13800000001" },
    { relation: "母亲", name: "家长乙", phone: "13800000002" },
  ];
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    const row = relation => '<fieldset>' + relation + '</fieldset>' +
      '<label>姓名<input></label><label>电话<input></label>';
    form.innerHTML = '<section data-section="家庭情况">' +
      '<div data-entry>' + row('<label>关系<select><option value="2">母亲</option><option value="1">父亲</option></select></label>') + '</div>' +
      '<fieldset>' + row('<legend>关系</legend><label><input type="radio" name="rel" value="1" checked>父亲</label>' +
        '<label><input type="radio" name="rel" value="2">母亲</label>') + '</fieldset></section>';
  });
  await fill(connection, "blank");
  assert.deepEqual(await page.locator("form input:not([type=radio])").evaluateAll(inputs => inputs.map(el => el.value)),
    ["家长乙", "13800000002", "家长甲", "13800000001"]);
});

test("在校经历补空不重建已有职位或手动清空的输入框，其他字段仍填写", async t => {
  const selected = profile();
  selected.data.campus = ["甲", "乙", "丙"].map(() => ({ type: "社团组织", title: "干事" }));
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    const type = '<label>经历类型<select><option></option><option>社团组织</option></select></label>';
    const row = control => '<div data-entry>' + control + '<label>职位<input></label></div>';
    form.innerHTML = '<section data-section="在校经历">' + row(type) +
      row('<div role="group" aria-label="校园经历">' + type + '</div>') +
      row('<fieldset>' + type + '</fieldset>') + '</section><label>邮箱<input></label>';
    form.querySelector("input").value = "网站预填";
    for (const select of form.querySelectorAll("select"))
      select.onchange = () => { select.closest("[data-entry]").querySelector("input").outerHTML = "<input>"; };
  });
  await page.locator("form input").nth(1).fill("手改职位");
  await page.locator("form input").nth(2).fill("主动清空");
  await page.locator("form input").nth(2).clear();
  const state = await fill(connection, "blank");
  assert.deepEqual(await page.locator("form input").evaluateAll(items => items.map(x => x.value)),
    ["网站预填", "手改职位", "", selected.data.basic.email]);
  assert.deepEqual(await page.locator("form select").evaluateAll(items => items.map(x => x.value)), ["", "", ""]);
  assert.ok(state.pending >= 3);
});

test("在校经历单选后重读新建字段，含糊、禁用和搜索输入不代选", async t => {
  const selected = profile();
  selected.data.campus = [{ type:"社团组织", organization:"阅读社", title:"干事", responsibilities:"整理材料" }];
  selected.data.basic.ethnicity = "汉族";
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    const item = (label, control) => '<div class="el-form-item"><label class="el-form-item__label">' +
      label + '</label><div class="el-form-item__content">' + control + '</div></div>';
    const select = (options, readonly = "readonly") => '<div class="el-select"><div class="el-input"><input ' +
      readonly + ' class="el-input__inner"></div><div hidden class="el-select-dropdown"><ul class="el-select-dropdown__list">' +
      options.map(text => '<li class="el-select-dropdown__item">' + text + '</li>').join("") + '</ul></div></div>';
    form.innerHTML = '<section data-section="在校经历"><div class="module-card__body"><div class="array-group">' +
      item("经历类型", select(["社会实践","社团组织"])) + '<div id="replace">' + item("职位","<input>") +
      '</div></div></div></section><section data-section="基本信息">' +
      item("性别", select(["女","女"])) + item("民族", select(["汉族"])) + item("姓名", select(["合成甲"], "")) + '</section>';
    form.querySelectorAll("li")[4].classList.add("is-disabled");
    window.hits = [];
    form.querySelectorAll("li").forEach(option => option.onclick = () => {
      window.hits.push(option.textContent);
      option.classList.add("selected");
      option.closest(".el-select").querySelector("input").value = option.textContent;
      queueMicrotask(() => {
        document.querySelector("#replace").innerHTML = item("组织名称","<input>") + item("职位","<input>") +
          item("工作内容","<textarea></textarea>");
      });
    });
  });
  const result = await fill(connection);
  assert.deepEqual(await page.evaluate(() => window.hits), ["社团组织"]);
  assert.deepEqual(await page.locator("form input, form textarea").evaluateAll(items => items.map(x => x.value)),
    ["社团组织", "阅读社", "干事", "整理材料", "", "", ""]);
  assert.equal(result.pending, 3);
});

async function cityForm(t, scenario) {
  const selected = profile();
  selected.data.basic.hometown = ["slow", "cached", "stale"].includes(scenario) ? "新省同名市" :
    scenario === "first" ? "浙江省杭州" : "广东省深圳";
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate((form, scenario) => {
    const option = text => '<div class="cascader-item"><div class="cascader-item-content">' + text + '</div></div>';
    form.innerHTML = '<div class="city-filter-in-form">' +
      '<div class="city-cascader" aria-label="籍贯" aria-describedby="menu"><span class="city-cascader-value"> </span></div>' +
      '<div hidden class="nc-city-cascader-popover" id="menu"><div class="cascader-menu">' +
      ["广东省", "浙江省", "新省"].map(option).join("") + '</div><div class="cascader-menu"></div></div></div>';
    const [parent, cities] = form.querySelectorAll(".cascader-menu");
    const picker = form.querySelector(".city-cascader");
    picker.style.height = "24px";
    const show = province => {
      const city = province === "广东省" ? "深圳" : province === "浙江省" ? "杭州" : "同名市";
      cities.innerHTML = '<div class="cascader-item"><label class="el-radio cascader-item-content">' +
        '<input type="radio" value="' + province + city + '">' + city + '</label></div>';
    };
    show("旧省");
    window.changes = [];
    parent.onclick = e => {
      const province = e.target.textContent;
      if (scenario === "stale") return;
      if (scenario === "cached") setTimeout(() => show("旧省"), 65);
      const restoring = province === "广东省" && picker.dataset.selected === "浙江省杭州";
      setTimeout(() => show(province), province === "新省" || restoring && scenario === "advance" ? 250 : 0);
    };
    cities.onchange = e => {
      window.changes.push(e.target.value);
      picker.dataset.selected = e.target.value;
      picker.firstChild.textContent = e.target.parentElement.textContent;
      if (e.target.value === "浙江省杭州" && scenario !== "advance")
        setTimeout(() => picker.setAttribute("aria-invalid", "true"), scenario === "late" ? 139 : 0);
      else picker.removeAttribute("aria-invalid");
    };
  }, scenario);
  await fill(connection);
  return { page, connection, picker: page.locator(".city-cascader") };
}
for (const scenario of ["slow", "cached"]) {
  test("省市第二列延迟刷新时，不选旧省的同名市 " + scenario, async t => {
    const { page, picker, connection } = await cityForm(t, scenario);
    assert.deepEqual(await page.evaluate(() => window.changes), ["新省同名市"]);
    assert.equal(await picker.getAttribute("data-selected"), "新省同名市");
    assert.equal(connection.state().results.find(r => r.label === "籍贯")?.status, "filled");
  });
}
test("省市第二列始终未刷新时，保留空白并标待处理", async t => {
  const { picker, connection } = await cityForm(t, "stale");
  assert.equal(await picker.getAttribute("data-selected"), null);
  assert.equal(connection.state().results.find(r => r.label === "籍贯")?.status, "pending");
});
test("首次省市校验失败时撤销选择，回读空值", async t => {
  const { page, picker, connection } = await cityForm(t, "first");
  assert.equal(await picker.getAttribute("data-selected"), "");
  assert.equal(await page.locator(".cascader-menu input:checked").count(), 0);
  assert.equal(connection.state().results.find(r => r.label === "籍贯")?.status, "pending");
});
for (const scenario of ["immediate", "late", "cleared", "removed", "advance"]) {
  test("省市换档按写入前的网页状态恢复并回读 " + scenario, async t => {
    const { page, picker, connection } = await cityForm(t, scenario);
    assert.equal(await picker.getAttribute("data-selected"), "广东省深圳");
    const form = page.locator("form").first();
    await form.evaluate((form, scenario) => {
      const picker = form.querySelector(".city-cascader");
      const [parent, cities] = form.querySelectorAll(".cascader-menu");
      if (scenario === "cleared") {
        picker.firstChild.textContent = picker.dataset.selected = "";
        cities.querySelector("input").checked = false;
      } else if (scenario === "removed") {
        const render = parent.onclick;
        parent.onclick = e => e.target.textContent === "广东省" ? cities.replaceChildren() : render(e);
      } else if (scenario === "advance") {
        form.insertAdjacentHTML("beforeend", '<label>姓名<input></label><button type="button">下一步</button>');
        form.querySelector("label > input:not([type=radio])").onchange = () => picker.setAttribute("aria-invalid", "true");
        form.querySelector("button").onclick = () => {
          form.dataset.next = picker.dataset.selected;
          form.innerHTML = '<label>学校<input></label>';
        };
      }
    }, scenario);
    const next = profile("第二份");
    next.data.basic.hometown = "浙江省杭州";
    await connection.switchProfile(next, []);
    await connection.fill(scenario === "cleared" ? "blank" : "full", scenario === "advance");
    await connection.job;
    const result = () => connection.state().results.findLast(r => r.label === "籍贯");
    if (scenario === "advance") assert.equal(await form.getAttribute("data-next"), "广东省深圳");
    await until(() => result()?.status === "pending", "等待城市校验结果");
    if (scenario !== "advance")
      assert.equal(await picker.getAttribute("data-selected"), scenario === "cleared" ? "" : "广东省深圳");
    if (scenario === "removed") assert.deepEqual(await page.evaluate(() => window.changes), ["广东省深圳"]);
    assert.equal(result().actual, scenario === "cleared" ? "" : "深圳");
  });
}

test("省市控件按所属菜单精确选择，找不到的城市留给用户，不碰搜索框", async t => {
  const selected = profile();
  selected.data.basic.hometown = "广东省深圳";
  selected.data.basic.studentOrigin = "未收录市";
  const { page, connection } = await setup(t, selected);
  await page.locator("form").first().evaluate(form => {
    form.innerHTML = "";
    for (const [i, name] of ["籍贯", "生源地", "期望工作城市"].entries()) {
      const option = text => '<div class="cascader-item"><div class="cascader-item-content">' + text + '</div></div>';
      const root = document.createElement("div");
      root.className = "city-filter-in-form";
      root.innerHTML = '<div class="city-cascader" aria-label="' + name + '" aria-describedby="menu' + i +
        '"><div class="city-cascader-value"><span class="city-cascader-placeholder">请选择</span></div></div>' +
        '<div hidden class="nc-city-cascader-popover" id="menu' + i + '"><div class="cascader-menu">' +
        option("热门") + option("广东省") + '</div><div class="cascader-menu"></div><input aria-label="姓名"></div>';
      const [parent, cities] = root.querySelectorAll(".cascader-menu");
      parent.onclick = e => {
        const city = e.target.textContent === "热门" ? "杭州" : "深圳";
        cities.innerHTML = '<div class="cascader-item"><label class="el-radio cascader-item-content">' +
          '<input type="radio" value="' + city + '">' + city + '</label></div>';
      };
      cities.onchange = e => { root.querySelector(".city-cascader-value").textContent = e.target.value; };
      form.append(root);
    }
  });
  const result = await fill(connection);
  assert.deepEqual(await page.locator(".city-cascader-value").allTextContents(), ["深圳", "请选择", "杭州"]);
  assert.equal(result.pending, 1);
  assert.deepEqual(await page.locator("form input[aria-label=姓名]").evaluateAll(items => items.map(x => x.value)), ["", "", ""]);
});

test("R20 联系人字段被普通 form-group 包住也不会使用本人资料，旁边的本人资料仍可填写", async (t) => {
  const rows = [];
  for (const shape of ["直接分组", "无标题内层", "内层联系方式", "ARIA 外层"]) {
    const first = profile("合成甲"), second = profile("合成乙");
    second.data.basic.phone = "13800000002";
    const { page, connection } = await setup(t, first);
    await page.locator("form").evaluate((form, shape) => {
      const field = (label, hint) => '<label>' + label + '<input autocomplete="' + hint + '"></label>';
      const fields = [field("姓名", "name"), field("电话", "tel")];
      let controls = fields.join("");
      if (shape === "无标题内层") controls = fields.map((html) => '<div class="form-group">' + html + '</div>').join("");
      if (shape === "内层联系方式" || shape === "ARIA 外层") controls = '<div class="form-group"><h3>联系方式</h3>' + controls + '</div>';
      const alternate = shape === "ARIA 外层"
        ? '<span id="role-label">本人资料</span><div role="group" id="alternate" aria-labelledby="role-label">' + controls + '</div>'
        : '<fieldset id="alternate"><legend id="role-label">本人资料</legend>' + controls + '</fieldset>';
      const self = shape === "直接分组" ? '<fieldset id="self"><legend>个人资料</legend>' + fields.join("") + '</fieldset>' : '<div id="self">' + fields.join("") + '</div>';
      form.innerHTML = '<div class="form-group">' + alternate + self + '</div><button type="button">填写紧急联系人</button>';
      form.querySelector("button").onclick = () => {
        form.querySelector("#role-label").textContent = "紧急联系人";
        for (const el of form.querySelectorAll("#alternate input")) el.value = "";
      };
    }, shape);
    const values = (section) => page.locator(section + " input").evaluateAll((els) => els.map((el) => el.value));
    await fill(connection);
    const before = await values("#alternate");
    await page.getByRole("button", { name: "填写紧急联系人" }).click();
    const contacts = (await connection.inspect()).slice(0, 2);
    const pending = () => contacts.every((f) => connection.results.some((r) => r.fieldId === f.id && r.status === "pending" && !r.path));
    await fill(connection, "blank");
    const afterBlank = await values("#alternate"), blankPending = pending();
    await connection.switchProfile(second, []);
    await fill(connection);
    rows.push({ shape, before, afterBlank, blankPending, afterSwitch: await values("#alternate"), switchPending: pending(), self: await values("#self") });
  }
  t.diagnostic(JSON.stringify(rows));
  for (const row of rows) assert.deepEqual(row, { shape: row.shape, before: ["合成甲", profile().data.basic.phone],
    afterBlank: ["", ""], blankPending: true, afterSwitch: ["", ""], switchPending: true, self: ["合成乙", "13800000002"] });
});

async function missingRequiredPhone(t, navigate = false) {
  const selected = profile();
  delete selected.data.basic.phone;
  const { page, connection } = await setup(t, selected);
  await page.locator("form").evaluate((form, navigate) => {
    form.innerHTML = '<label><span>手机</span><input id="phone" type="tel" required pattern="1[0-9]{10}"></label><button type="button">下一步</button>';
    form.querySelector("button").onclick = () => {
      const input = form.querySelector("input");
      sessionStorage.setItem("atNext", JSON.stringify({ value: input.value, marked: input.hasAttribute("data-super-offer-pending") }));
      if (navigate) location.href = "/step2";
    };
  }, navigate);
  await fill(connection, "blank");
  return { page, connection, phone: page.locator("#phone") };
}

test("R20 档案缺必填手机，手填无效时保留待办，手填有效直接翻页时旧行准确归档", async (t) => {
  const { page, connection, phone } = await missingRequiredPhone(t, true);
  const original = connection.documentId;
  const row = () => connection.results.find((r) => r.documentId === original && r.label === "手机");
  assert.equal(row().status, "pending");
  assert.ok(await phone.getAttribute("data-super-offer-pending"));
  await phone.fill("123");
  await connection.advance(false);
  const invalid = { value: await phone.inputValue(), marked: !!await phone.getAttribute("data-super-offer-pending"), status: row().status,
    clicked: !!await page.evaluate(() => sessionStorage.getItem("atNext")) };
  const valid = "13800000001";
  await phone.fill(valid);
  await connection.advance(false);
  await page.waitForURL("**/step2");
  const actual = { invalid, atNext: await page.evaluate(() => JSON.parse(sessionStorage.getItem("atNext"))),
    status: row().status, recorded: row().actual, pending: connection.state().pending };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { invalid: { value: "123", marked: true, status: "pending", clicked: false },
    atNext: { value: valid, marked: false }, status: "preserved", recorded: valid, pending: 0 });
});

test("R20 网站脚本替换手机号或控件改问联系人，不能为原手机待办记作本人修正", async (t) => {
  const rows = [];
  for (const mode of ["脚本填写", "本人无效后脚本替换", "改题后手填"]) {
    const { page, connection, phone } = await missingRequiredPhone(t);
    if (mode === "改题后手填") {
      await page.locator("label span").evaluate((el) => { el.textContent = "紧急联系人手机"; });
      await phone.fill("13800000001");
    } else {
      if (mode === "本人无效后脚本替换") await phone.fill("123");
      await phone.evaluate((el) => {
        el.value = "13800000001";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await connection.advance(false);
    const original = connection.results.find((r) => r.label === "手机");
    rows.push({ mode, value: await phone.inputValue(), status: original?.status, pending: connection.state().pending });
  }
  t.diagnostic(JSON.stringify(rows));
  for (const row of rows) assert.deepEqual(row, { mode: row.mode, value: "13800000001", status: "pending", pending: 1 });
});

test("R20 普通下一步能读取未取消的点击，停止冒泡仍打开原生 popover", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input></label><button type="button" popovertarget="stage"><span>下一步</span></button><output>第一步</output><div id="stage" popover>第二步内容</div>';
    form.querySelector("button").onclick = (event) => {
      event.stopPropagation();
      window.cancelledAtHandler = event.defaultPrevented;
      if (!event.defaultPrevented) form.querySelector("output").value = "第二步";
    };
  });
  const read = () => page.evaluate(() => ({ cancelled: window.cancelledAtHandler, step: document.querySelector("output").value, open: document.querySelector("#stage").matches(":popover-open") }));
  await fill(connection);
  await connection.advance(false);
  const automatic = await read();
  await page.locator("#stage").evaluate((el) => { if (el.matches(":popover-open")) el.hidePopover(); });
  await page.getByRole("button", { name: "下一步" }).click();
  const manual = await read(), expected = { cancelled: false, step: "第二步", open: true };
  t.diagnostic(JSON.stringify({ automatic, manual }));
  assert.deepEqual(automatic, expected);
  assert.deepEqual(manual, expected);
});

test("R20 下一步处理器把点击交给内部文字并改为提交，停止冒泡也不会代交", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input></label><button type="button"><span>下一步</span></button>';
    const next = form.querySelector("button"), caption = next.firstElementChild;
    window.submits = 0; window.targets = [];
    window.addEventListener("submit", (event) => { window.submits++; event.preventDefault(); }, true);
    next.onclick = (event) => {
      window.targets.push(event.target.tagName);
      if (event.target === next) { caption.click(); return; }
      event.stopPropagation();
      next.type = "submit"; caption.textContent = "最终提交"; next.onclick = null;
    };
  });
  await fill(connection);
  await connection.advance(false);
  const automatic = await page.evaluate(() => window.submits);
  await page.getByRole("button", { name: "最终提交" }).click();
  const actual = { automatic, ...await page.evaluate(() => ({ afterPerson: window.submits, targets: window.targets })) };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { automatic: 0, afterPerson: 1, targets: ["BUTTON", "SPAN"] });
});

test("R19 主动断开先撤写权限，已发生的网页回滚进入最后的进度", async (t) => {
  const { page, connection, events } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>邮箱<input type="email" id="email"></label>';
    const email = form.querySelector("input");
    email.oninput = () => { if (email.value !== "later@example.invalid") email.removeAttribute("aria-invalid"); };
  });
  await fill(connection);
  const next = profile("合成乙");
  next.data.basic.email = "later@example.invalid";
  await connection.switchProfile(next, []);
  await fill(connection);
  await page.locator("#email").evaluate((el) => el.setAttribute("aria-invalid", "true"));
  await page.waitForFunction((value) => document.querySelector("#email").value === value, profile().data.basic.email);
  t.mock.method(browser, "close", async () => {});
  const runId = connection.runId;
  const closing = connection.dispatch({ kind: "disconnect", runId });
  await assert.rejects(connection.dispatch({ kind: "fill", mode: "full", runId }), { code: "STALE_TASK" });
  const returned = await closing;
  const saved = events.findLast((e) => e.event === "state" && e.state.status === "disconnected").state;
  const row = saved.results.find((r) => r.label === "邮箱");
  const actual = { webpage: await page.locator("#email").inputValue(), marked: !!await page.locator("#email").getAttribute("data-super-offer-pending"),
    recorded: row.actual, status: row.status, pending: saved.pending, sameRun: returned.runId === runId && saved.runId === runId, overlay: await page.locator("#super-offer-controls").count() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { webpage: profile().data.basic.email, marked: true, recorded: profile().data.basic.email, status: "pending", pending: 1, sameRun: true, overlay: 0 });
});

test("R19 断开时心跳已从网页读走的校验回执仍归档至原任务", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>邮箱<input type="email"></label>';
    const input = form.querySelector("input");
    input.oninput = () => { if (!input.value) input.removeAttribute("aria-invalid"); };
  });
  await fill(connection);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, packet) => {
    const result = await evaluate(method, packet);
    if (method === "reconcile" && result.length) { entered.resolve(); await release.promise; }
    return result;
  });
  await page.locator("input").evaluate((el) => el.setAttribute("aria-invalid", "true"));
  await page.waitForFunction(() => document.querySelector("input").value === "");
  const tick = connection.changed();
  await entered.promise;
  t.mock.method(browser, "close", async () => {});
  const closing = connection.dispatch({ kind: "disconnect", runId: connection.runId });
  release.resolve();
  const [state] = await Promise.all([closing, tick]);
  const actual = { status: state.results[0].status, recorded: state.results[0].actual, webpage: await page.locator("input").inputValue(), pending: state.pending };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { status: "pending", recorded: "", webpage: "", pending: 1 });
});

test("R19 首个字段已写后被网站回滚，填写回执在途时断开也能恢复此项", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>邮箱<input type="email"></label><label>GitHub<input id="tail"></label>';
    const email = form.querySelector("input");
    email.oninput = () => { if (!email.value) email.removeAttribute("aria-invalid"); };
  });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, packet) => {
    const value = await evaluate(method, packet);
    if (method === "write" && value.label === "邮箱") { entered.resolve(); await release.promise; }
    return value;
  });
  await connection.fill("full", false);
  await entered.promise;
  await page.locator('input[type=email]').evaluate((el) => el.setAttribute("aria-invalid", "true"));
  await page.waitForFunction(() => document.querySelector('input[type=email]').value === "");
  t.mock.method(browser, "close", async () => {});
  const final = await connection.dispatch({ kind: "disconnect", runId: connection.runId });
  release.resolve();
  await connection.job;
  const row = final.results.find((r) => r.label === "邮箱");
  const actual = { status: row?.status ?? null, recorded: row?.actual ?? null, pending: final.pending, tail: await page.locator("#tail").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { status: "pending", recorded: "", pending: 1, tail: "" });
});

test("R19 新一轮填写尚未更新到网页时断开也会撤掉上一代浮框", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => { form.innerHTML = '<label>姓名<input></label>'; });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, packet) => {
    if (method === "update" && packet.status === "running") { entered.resolve(); await release.promise; }
    return evaluate(method, packet);
  });
  const started = connection.fill("full", false).catch((error) => error.code);
  await entered.promise;
  t.mock.method(browser, "close", async () => {});
  const final = await connection.dispatch({ kind: "disconnect", runId: connection.runId });
  release.resolve();
  const actual = { status: final.status, interrupted: await started, overlay: await page.locator("#super-offer-controls").count(), name: await page.locator("form input").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { status: "disconnected", interrupted: "STALE_TASK", overlay: 0, name: "" });
});

test("R19 手动下一步触发网站迟到校验时，网页和清单保留已恢复的原值", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>邮箱<input type="email" required></label><button type="button">下一步</button>';
    const email = form.querySelector("input");
    email.oninput = () => { if (!email.value.startsWith("later")) email.setCustomValidity(""); };
    form.querySelector("button").onclick = () => setTimeout(() => {
      email.setCustomValidity("当前邮箱不可用"); window.rejected = true;
    }, 125);
  });
  await fill(connection);
  const original = await page.locator("input").inputValue(), next = profile("合成乙");
  next.data.basic.email = "later@example.invalid";
  await connection.switchProfile(next, []);
  await fill(connection);
  await connection.dispatch(advanceCommand(connection));
  await page.waitForFunction(() => window.rejected);
  await until(() => connection.results.some((r) => r.status === "pending"), "等待网页校验进入清单").catch(() => {});
  const row = connection.results.find((r) => r.label === "邮箱");
  const actual = { ...await page.locator("input").evaluate((el) => ({ webpage: el.value, valid: el.validity.valid, marked: el.hasAttribute("data-super-offer-pending") })),
    recorded: row.actual, status: row.status, pending: connection.state().pending };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { webpage: original, valid: true, marked: true, recorded: original, status: "pending", pending: 1 });
});

test("R19 手改无效必填项后马上下一步，旧页按这次回读的值归档", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>现场编号<input required pattern="[0-9]+" value="abc"></label><button type="button">下一步</button>';
    form.querySelector("button").onclick = () => {
      const input = form.querySelector("input");
      sessionStorage.setItem("atNext", JSON.stringify({ value: input.value, marked: input.hasAttribute("data-super-offer-pending") }));
      location.href = "/step2";
    };
  });
  const original = connection.documentId;
  await fill(connection);
  assert.equal(connection.state().pending, 1);
  await connection.advance(false);
  assert.equal(page.url(), server.url + "/");
  await page.locator("form input").fill("123");
  await connection.advance(false);
  await page.waitForURL("**/step2");
  const row = connection.results.find((r) => r.documentId === original && r.label === "现场编号");
  const actual = { atNext: await page.evaluate(() => JSON.parse(sessionStorage.getItem("atNext"))), status: row.status, recorded: row.actual, pending: connection.state().pending };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { atNext: { value: "123", marked: false }, status: "preserved", recorded: "123", pending: 0 });
});

test("R19 同网址六百毫秒后整体换步只填一次，临时增项和人工停止都不会重进下一步", async (t) => {
  const results = [];
  for (const mode of ["自动", "手动", "停止"]) {
    const { page, connection } = await setup(t);
    await page.locator("form").evaluate((form) => {
      form.innerHTML = '<label>姓名<input></label><button type="button">下一步</button>';
      window.clicks = window.writes = 0;
      form.addEventListener("input", (e) => { if (e.target.id === "tail") window.writes++; });
      form.querySelector("button").onclick = () => {
        if (++window.clicks > 1) return;
        form.insertAdjacentHTML("beforeend", '<label>附注<input></label>');
        setTimeout(() => {
          form.innerHTML = '<p>载入下一步</p>';
          setTimeout(() => { form.innerHTML = '<label>GitHub<input id="tail"></label><button type="submit">最终提交申请</button>'; }, 30);
        }, 600);
      };
    });
    await connection.fill("full", mode !== "手动");
    await connection.job;
    if (mode === "手动") await connection.advance(false);
    if (mode === "停止") await connection.control("stop");
    await page.locator("#tail").waitFor();
    if (mode === "自动") await until(() => connection.results.some((r) => r.label === "GitHub"), "等候第二步填写").catch(() => {});
    results.push({ mode, value: await page.locator("#tail").inputValue(), ...await page.evaluate(() => ({ clicks: window.clicks, writes: window.writes, submissions: window.submissions })) });
  }
  t.diagnostic(JSON.stringify(results));
  assert.deepEqual(results, [
    { mode: "自动", value: profile().data.basic.github, clicks: 1, writes: 1, submissions: 0 },
    { mode: "手动", value: "", clicks: 1, writes: 0, submissions: 0 },
    { mode: "停止", value: "", clicks: 1, writes: 0, submissions: 0 },
  ]);
});

test("R19 表单保留全局字段而只替换局部栏目时，等待本人确认页面进度", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input id="name"></label><fieldset><legend>基础栏目</legend><label>邮箱<input type="email"></label></fieldset><button type="button">下一步</button>';
    const next = form.querySelector("button");
    window.clicks = 0;
    next.onclick = () => {
      window.clicks++;
      const fieldset = form.querySelector("fieldset");
      fieldset.innerHTML = '<legend>新增栏目</legend><label>GitHub<input id="tail"></label>';
      const final = document.createElement("button");
      final.type = "submit"; final.textContent = "最终提交申请";
      next.replaceWith(final);
    };
  });
  await connection.fill("full", true);
  await connection.job;
  await page.locator("#tail").waitFor();
  await connection.inspect();
  await connection.job;
  const actual = { global: await page.locator("#name").inputValue(), partial: await page.locator("#tail").inputValue(),
    ...await page.evaluate(() => ({ clicks: window.clicks, submitted: window.submissions })) };
  await connection.fill("blank", false);
  await connection.job;
  actual.afterExplicitFill = await page.locator("#tail").inputValue();
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { global: profile().data.basic.name, partial: "", clicks: 1, submitted: 0,
    afterExplicitFill: profile().data.basic.github });
});

test("R19 下一步按钮在点击中变成最终提交也不产生提交事件，正常按钮和链接仍能前进", async (t) => {
  const rows = [];
  for (const mode of ["原地变成提交", "普通按钮", "普通链接"]) {
    const { page, connection } = await setup(t);
    await page.locator("form").evaluate((form, mode) => {
      const button = mode === "普通链接" ? '<a href="/step2" role="button">下一步</a>' : '<button type="button">下一步</button>';
      form.innerHTML = '<label>姓名<input></label>' + button;
      sessionStorage.setItem("submits", "0");
      window.addEventListener("submit", (event) => {
        sessionStorage.setItem("submits", String(Number(sessionStorage.getItem("submits")) + 1));
        event.preventDefault();
      }, true);
      const next = form.querySelector("button");
      if (mode === "普通按钮") next.onclick = () => { location.href = "/step2"; };
      if (mode === "原地变成提交") next.onclick = () => {
        next.type = "submit"; next.textContent = "最终提交"; next.onclick = null;
      };
    }, mode);
    await connection.fill("full", true);
    await connection.job;
    let value = "", afterPerson = null;
    if (mode !== "原地变成提交") {
      await page.waitForURL("**/step2");
      await until(() => connection.results.some((r) => r.label === "GitHub"), "普通下一步实际进入第二页");
      value = await page.locator("#tail").inputValue();
    }
    const submitted = await page.evaluate(() => Number(sessionStorage.getItem("submits")));
    if (mode === "原地变成提交") {
      await page.getByRole("button", { name: "最终提交" }).click();
      afterPerson = await page.evaluate(() => Number(sessionStorage.getItem("submits")));
    }
    rows.push({ mode, submitted, afterPerson, value });
  }
  t.diagnostic(JSON.stringify(rows));
  assert.deepEqual(rows, [
    { mode: "原地变成提交", submitted: 0, afterPerson: 1, value: "" },
    { mode: "普通按钮", submitted: 0, afterPerson: null, value: profile().data.basic.github },
    { mode: "普通链接", submitted: 0, afterPerson: null, value: profile().data.basic.github },
  ]);
});

test("R19 网站拦下下一步链接后本人打开同一地址仍撤权，真实链接跳转则继续", async (t) => {
  const rows = [];
  for (const cancel of [true, false]) {
    const { page, connection } = await setup(t);
    await page.locator("form").evaluate((form, cancel) => {
      form.innerHTML = '<label>姓名<input></label><a role="button" href="/step2">下一步</a>';
      if (cancel) form.querySelector("a").onclick = (event) => { event.preventDefault(); window.blocked = true; };
    }, cancel);
    await connection.fill("full", true);
    await connection.job;
    if (cancel) {
      assert.ok(await page.evaluate(() => window.blocked));
      await page.goto(server.url + "/step2");
    }
    await page.waitForURL("**/step2");
    await until(() => connection.results.some((r) => r.label === "GitHub") || !connection.context && connection.message.includes("离开"), "核对下一步链接的实际导航");
    rows.push({ cancel, overlay: await page.locator("#super-offer-controls").count(), field: await page.locator("#tail").inputValue(), submitted: await page.evaluate(() => window.submissions) });
  }
  t.diagnostic(JSON.stringify(rows));
  assert.deepEqual(rows, [
    { cancel: true, overlay: 0, field: "", submitted: 0 },
    { cancel: false, overlay: 1, field: profile().data.basic.github, submitted: 0 },
  ]);
});

test("R19 下一步仅跟随同岗顶层请求的重定向链，跨源跨岗及本人改道均撤权", async (t) => {
  const openServer = async (respond) => {
    const local = createServer(respond);
    await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => local.close(resolve)));
    return "http://127.0.0.1:" + local.address().port;
  };
  let origin;
  const foreign = await openServer((_req, res) => { res.writeHead(302, { Location: origin + "/end?jobId=A" }); res.end(); });
  origin = await openServer((req, res) => {
    const url = new URL(req.url, origin);
    if (["/next", "/hop"].includes(url.pathname)) {
      let destination = "/end?jobId=A";
      if (url.pathname === "/next") {
        const kind = url.searchParams.get("kind");
        if (kind === "跨源") destination = foreign + "/return";
        else if (kind === "终点换岗") destination = "/end?jobId=B";
        else destination = "/hop?jobId=" + (kind === "中途换岗" ? "B" : "A");
      }
      res.writeHead(302, { Location: destination }); res.end(); return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const form = url.pathname === "/end" ? '<label>GitHub<input id="tail"></label><button type="submit">最终提交申请</button>'
      : '<label>姓名<input></label><button type="button">下一步</button><a id="manual">手动链接</a>';
    res.end('<!doctype html><form onsubmit="window.submitted++;return false">' + form + '</form><script>window.submitted=0</script>');
  });
  const results = [];
  for (const kind of ["同岗", "跨源", "中途换岗", "终点换岗", "人工"]) {
    const { page, connection } = await setup(t, profile(), "/apply?jobId=A", origin);
    await page.locator("form").evaluate((form, kind) => {
      const next = "/next?jobId=A&kind=" + encodeURIComponent(kind);
      form.querySelector("button").onclick = () => { if (kind !== "人工") location.href = next; };
      form.querySelector("a").href = next;
    }, kind);
    await connection.fill("full", true);
    await connection.job;
    if (kind === "人工") await page.locator("#manual").click();
    await page.waitForURL("**/end?jobId=*");
    await until(() => connection.results.some((r) => r.label === "GitHub") || (!connection.context && connection.message.includes("离开")), "等候重定向后的挂载或撤权");
    results.push({ kind, panel: await page.locator("#super-offer-controls").count(), field: await page.locator("#tail").inputValue(), submitted: await page.evaluate(() => window.submitted) });
  }
  t.diagnostic(JSON.stringify(results));
  assert.deepEqual(results, ["同岗", "跨源", "中途换岗", "终点换岗", "人工"].map((kind) => ({
    kind, panel: Number(kind === "同岗"), field: kind === "同岗" ? profile().data.basic.github : "", submitted: 0,
  })));
});

test("R19 再次补空或换档时仍不会把本人资料填给紧急联系人", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>性别<select><option></option><option>女</option></select></label><label id="question"><span>姓名</span><input id="changing" autocomplete="name"></label>'
      + '<fieldset><legend>紧急联系人</legend><label>姓名<input id="other-name" autocomplete="name"></label><label>电话<input id="other-phone" autocomplete="tel"></label></fieldset>'
      + '<label>对接方登记名称<input id="other-caption" autocomplete="name"></label><label>姓名<input id="own-name" autocomplete="name"></label><input id="opaque-9" autocomplete="email"><label>GitHub<input id="tail"></label>';
    form.querySelector("select").addEventListener("change", () => { form.querySelector("#question span").textContent = "紧急联系人姓名"; });
  });
  await fill(connection);
  await fill(connection,"blank");
  const afterBlank = await page.locator("#changing").inputValue();
  const second = profile("第二档案"); second.data.basic.name="第二本人";
  await connection.switchProfile(second,[]);
  const { results } = await fill(connection,"full");
  const values = await page.locator("input").evaluateAll(inputs=>Object.fromEntries(inputs.map(el=>[el.id,el.value])));
  const contact = results.find(row=>row.label==="紧急联系人姓名");
  t.diagnostic(JSON.stringify({afterBlank,values,contactStatus:contact?.status,path:contact?.path}));
  assert.equal(afterBlank,"");
  assert.equal(values.changing,"");
  assert.equal(values["other-name"],""); assert.equal(values["other-phone"],"");
  assert.equal(values["other-caption"],"");
  assert.equal(values["own-name"],second.data.basic.name);
  assert.equal(values["opaque-9"],second.data.basic.email);
  assert.equal(values.tail,second.data.basic.github);
  assert.equal(contact?.status,"pending"); assert.ok(!contact.path);
  assert.equal(await page.evaluate(()=>window.submissions),0);
});

{
  const minimal = (name) => { const selected = profile(name); selected.data.education = []; return selected; };
  const result = (connection, label) => connection.results.findLast((item) => item.label === label);
  test("R19 DOM 初次选定合法章节地址后返回页首仍保留原表填写归属", async (t) => {
    for (const top of ["#", "history"]) {
      const selected = profile("甲"); selected.data.education = [];
      const { page, connection } = await setup(t, selected);
      const base = page.url();
      await page.locator("form").evaluate((form, base) => { form.innerHTML = '<label>姓名<input id="name"></label><section id="education">教育经历</section><a id="top" href="' + base + '">返回页首</a>'; }, top === "#" ? "#" : base);
      await page.evaluate(() => { location.hash = "education"; });
      await until(() => connection.allowedPages.has(page.url()), "进入原表章节");
      const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
      await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: selected, profiles: [], autoAdvance: false });
      await connection.fill("full", false); await connection.job;
      const original = connection.documentId;
      if (top === "history") await page.goBack(); else await page.locator("#top").click();
      await new Promise((resolve) => setTimeout(resolve, 350));
      const fields = await connection.inspect();
      const next = profile("乙"); next.data.education = [];
      await connection.switchProfile(next, []); await connection.fill("full", false); await connection.job;
      const actual = { top, sameDocument: connection.documentId === original, owned: fields.find((item) => item.path === "basic.name")?.owned,
        value: await page.locator("#name").inputValue() };
      t.diagnostic(JSON.stringify(actual));
      assert.deepEqual(actual, { top, sameDocument: true, owned: true, value: "乙" });
    }
  });
  test("R19 DOM 无hash绝对地址引发真实新文档时不沿用旧DOM归属", async (t) => {
    const selected = profile("甲"); selected.data.education = [];
    const { page, connection } = await setup(t, selected);
    const base = page.url();
    await page.locator("form").evaluate((form, base) => {
      form.innerHTML = '<label>姓名<input id="name"></label><section id="education">教育经历</section><a id="top" href="' + base + '">返回页首</a>';
      window.originalDocument = true;
    }, base);
    await page.evaluate(() => { location.hash = "education"; });
    await until(() => connection.allowedPages.has(page.url()), "进入原表章节");
    const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
    await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: selected, profiles: [], autoAdvance: false });
    await connection.fill("full", false); await connection.job;
    const before = { timeOrigin: await page.evaluate(() => performance.timeOrigin), loaderId: (await connection.session.send("Page.getFrameTree")).frameTree.frame.loaderId };
    let navigationRequests = 0;
    page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigationRequests++; });
    await page.locator("#top").click();
    await page.waitForFunction(() => !window.originalDocument);
    await until(() => !connection.context, "实际新文档不得沿用章节world");
    const after = { timeOrigin: await page.evaluate(() => performance.timeOrigin), loaderId: (await connection.session.send("Page.getFrameTree")).frameTree.frame.loaderId };
    const actual = { before, after, navigationRequests, value: await page.locator("#name").inputValue(), originalDocument: await page.evaluate(() => !!window.originalDocument) };
    t.diagnostic(JSON.stringify(actual));
    assert.notEqual(after.timeOrigin, before.timeOrigin);
    assert.notEqual(after.loaderId, before.loaderId);
    assert.equal(navigationRequests, 1);
    assert.equal(actual.originalDocument, false);
    assert.equal(actual.value, "");
  });
  test("R19 DOM 原步校验重绘全部控件或追加字段不当作下一步", async (t) => {
    const rows = [];
    for (const extra of [false, true]) {
      const selected = profile(); selected.data.education = [];
      const { page, connection } = await setup(t, selected);
      await page.locator("form").evaluate((form, extra) => {
        form.innerHTML = '<div id="step-fields"><label>姓名<input></label></div><button type="button">下一步</button>';
        window.nextClicks = window.newWrites = 0;
        form.addEventListener("input", () => { if (window.redrawn) window.newWrites++; });
        form.querySelector("button").onclick = () => {
          if (++window.nextClicks > 1) return;
          setTimeout(() => {
            document.getElementById("step-fields").innerHTML = '<label>姓名<input id="redrawn"></label>' + (extra ? '<label>邮箱<input type="email"></label>' : '');
            window.redrawn = true;
          }, 600);
        };
      }, extra);
      await connection.fill("full", true); await connection.job;
      await page.locator("#redrawn").waitFor();
      await new Promise((resolve) => setTimeout(resolve, 1800));
      rows.push({ extra, name: await page.locator("#redrawn").inputValue(),
        ...await page.evaluate(() => ({ nextClicks: window.nextClicks, writes: window.newWrites, submissions: window.submissions })) });
    }
    t.diagnostic(JSON.stringify(rows));
    assert.deepEqual(rows, [false, true].map((extra) => ({ extra, name: "", nextClicks: 1, writes: 0, submissions: 0 })));
  });
  test("R19 DOM 常驻步骤按钮不阻断同址换表，复用成最终提交也绝不点击", async (t) => {
    const rows = [];
    for (const mode of ["within-final", "outside-final", "outside-next"]) {
      const selected = profile(); selected.data.education = [];
      const { page, connection } = await setup(t, selected);
      await page.locator("form").evaluate((form, mode) => {
        form.innerHTML = '<div id="step-fields"><label>姓名<input id="first"></label></div>';
        const button = document.createElement("button"); button.type = "button"; button.textContent = "下一步";
        (mode === "within-final" ? form : form.parentElement).append(button);
        window.stepClicks = window.finalClicks = window.newWrites = 0;
        form.addEventListener("input", (e) => { if (e.target.id !== "first") window.newWrites++; });
        button.onclick = () => {
          if (button.textContent === "最终提交申请") { window.finalClicks++; return; }
          const step = ++window.stepClicks;
          setTimeout(() => {
            document.getElementById("step-fields").innerHTML = step === 1
              ? '<label>GitHub<input id="tail"></label>' : '<label>邮箱<input id="last-email" type="email"></label>';
            if (mode !== "outside-next" || step === 2) button.textContent = "最终提交申请";
          }, 600);
        };
      }, mode);
      await connection.fill("full", true); await connection.job;
      await page.locator("#tail").waitFor();
      await until(() => connection.results.some((item) => item.label === (mode === "outside-next" ? "邮箱" : "GitHub") && item.status === "filled"), "等待常驻按钮后的下一步填写", 2500).catch(() => {});
      rows.push({ mode, value: await page.locator(mode === "outside-next" && await page.locator("#last-email").count() ? "#last-email" : "#tail").inputValue(),
        ...await page.evaluate(() => ({ nextClicks: window.stepClicks, finalClicks: window.finalClicks, writes: window.newWrites, submissions: window.submissions })) });
    }
    t.diagnostic(JSON.stringify(rows));
    assert.deepEqual(rows, ["within-final", "outside-final", "outside-next"].map((mode) => ({ mode,
      value: mode === "outside-next" ? profile().data.basic.email : profile().data.basic.github,
      nextClicks: mode === "outside-next" ? 2 : 1, finalClicks: 0, writes: mode === "outside-next" ? 2 : 1, submissions: 0 })));
  });
  test("R19 DOM 原生同值下拉按具体选项填写并跳过disabled optgroup", async (t) => {
    const snapshots = [];
    for (const disabled of [false, true]) {
      const { page, connection } = await setup(t, minimal());
      await page.locator("form").evaluate((form, disabled) => {
        form.innerHTML = '<label>性别<select id="gender"><option value="">请选择</option>' +
          (disabled ? '<optgroup disabled label="停用"><option value="same">女</option></optgroup>' : '<option value="same">男</option>') +
          '<option id="wanted" value="same">女</option></select></label><button type="submit">最终提交申请</button>';
      }, disabled);
      await fill(connection);
      snapshots.push({ disabled, actual: await page.locator("#gender").evaluate((el) => ({ id: el.selectedOptions[0].id, label: el.selectedOptions[0].label })),
        status: result(connection, "性别").status, recorded: result(connection, "性别").actual, submissions: await page.evaluate(() => window.submissions) });
    }
    t.diagnostic(JSON.stringify(snapshots));
    assert.deepEqual(snapshots, [false, true].map((disabled) => ({ disabled, actual: { id: "wanted", label: "女" }, status: "filled", recorded: "女", submissions: 0 })));
  });
  test("R19 DOM 下拉歧义、停用项、原有值与用户手改均不猜选", async (t) => {
    const rows = [];
    for (const mode of ["ambiguous-label", "ambiguous-value", "disabled", "existing", "manual"]) {
      const selected = minimal();
      if (mode === "ambiguous-value") selected.data.basic.gender = "same";
      const { page, connection } = await setup(t, selected);
      await page.locator("form").evaluate((form, mode) => {
        const choices = mode === "ambiguous-label" ? '<option value="a">女</option><option value="b">女</option>'
          : mode === "disabled" ? '<optgroup disabled label="停用"><option value="same">女</option></optgroup>'
            : '<option value="same"' + (mode === "existing" ? ' selected' : '') + '>男</option><option value="same">女</option>';
        form.innerHTML = '<label>性别<select id="gender"><option value=""></option>' + choices + '</select></label>';
      }, mode);
      if (mode === "manual") { await page.locator("#gender").focus(); await page.locator("#gender").press("ArrowDown"); }
      await fill(connection);
      rows.push({ mode, index: await page.locator("#gender").evaluate((el) => el.selectedIndex), status: result(connection, "性别").status });
    }
    t.diagnostic(JSON.stringify(rows));
    assert.deepEqual(rows, [
      { mode: "ambiguous-label", index: 0, status: "pending" }, { mode: "ambiguous-value", index: 0, status: "pending" },
      { mode: "disabled", index: 0, status: "pending" }, { mode: "existing", index: 1, status: "pending" }, { mode: "manual", index: 1, status: "preserved" },
    ]);
  });
  test("R19 DOM 同值下拉校验失败恢复原选项，网站选反不能报成功", async (t) => {
    for (const refusal of ["invalid", "reversed", "late"]) {
      const selected = minimal(); selected.data.basic.gender = "男";
      const { page, connection } = await setup(t, selected);
      await page.locator("form").evaluate((form) => { form.innerHTML = '<label>性别<select id="gender"><option value=""></option><option value="same">男</option><option value="same">女</option></select></label>'; });
      await fill(connection);
      await page.locator("#gender").evaluate((el, refusal) => el.addEventListener("change", () => {
        if (refusal === "reversed" && el.selectedIndex === 2) el.selectedIndex = 1;
        if (refusal === "late" && el.selectedIndex === 2)
          setTimeout(() => el.setCustomValidity("迟到的选项拒收"), 139);
        el.setCustomValidity(refusal === "invalid" && el.selectedIndex === 2 ? "选项拒收" : "");
      }), refusal);
      await connection.switchProfile(minimal("乙"), []);
      await fill(connection);
      if (refusal === "late") await until(() => result(connection, "性别")?.status === "pending", "等待同值选项迟到校验恢复");
      const row = result(connection, "性别"), actual = { refusal, index: await page.locator("#gender").evaluate((el) => el.selectedIndex), status: row.status, value: row.actual };
      t.diagnostic(JSON.stringify(actual));
      assert.deepEqual(actual, { refusal, index: 1, status: "pending", value: "男" });
    }
  });
  test("R19 DOM 岗位hash路由不能借同名章节丢弃岗位归属", async (t) => {
    const selected = minimal();
    const { page, connection } = await setup(t, selected);
    await page.locator("form").evaluate((form) => { form.innerHTML = '<label>姓名<input id="name"></label><section id="education">教育经历</section>'; });
    await page.evaluate(() => { location.hash = "/jobs/A"; });
    await until(() => !connection.context, "等待原任务在新岗位路由撤权");
    const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
    await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: selected, profiles: [], autoAdvance: false });
    await page.evaluate(() => { location.hash = "education"; });
    await until(() => !connection.context, "不将剥离岗位路由视作同表章节");
    assert.equal(await page.locator("#super-offer-controls").count(), 0);
    assert.equal(await page.locator("#name").inputValue(), "");
  });
  test("R19 DOM 章节返回原表页首保留归属，换档仍能更新工具填写内容", async (t) => {
    for (const back of ["history", "top-link"]) {
      const { page, connection } = await setup(t, minimal("甲"));
      await page.locator("form").evaluate((form) => { form.innerHTML = '<a id="chapter" href="#education">章节</a><a id="top" href="#">返回页首</a><label>姓名<input id="name"></label><section id="education">教育经历</section>'; });
      await fill(connection);
      const original = connection.documentId;
      await page.locator("#chapter").click();
      await until(() => connection.allowedPages.has(page.url()), "等待同表章节归属");
      if (back === "history") await page.goBack(); else await page.locator("#top").click();
      await new Promise((resolve) => setTimeout(resolve, 350));
      const fields = await connection.inspect();
      const before = { sameDocument: connection.documentId === original, owned: fields.find((item) => item.path === "basic.name")?.owned };
      await connection.switchProfile(minimal("乙"), []);
      await fill(connection);
      const actual = { back, ...before, name: await page.locator("#name").inputValue(), status: result(connection, "姓名").status };
      t.diagnostic(JSON.stringify(actual));
      assert.deepEqual(actual, { back, sameDocument: true, owned: true, name: "乙", status: "updated" });
    }
  });
  test("R19 DOM 换档缺项后补空保留旧值、红标和待办，明确手改仍优先", async (t) => {
    const selected = minimal("甲");
    const { page, connection } = await setup(t, selected);
    await page.locator("form").evaluate((form) => { form.innerHTML = '<label>手机<input id="phone"></label><label>姓名<input id="name"></label>'; });
    await fill(connection);
    const next = minimal("乙"); delete next.data.basic.phone;
    await connection.switchProfile(next, []);
    await fill(connection);
    const oldReason = await page.locator("#phone").getAttribute("data-super-offer-pending");
    await page.locator("#name").fill("本人修正");
    await fill(connection, "blank");
    const row = result(connection, "手机"), actual = { phone: await page.locator("#phone").inputValue(), reason: await page.locator("#phone").getAttribute("data-super-offer-pending"), status: row.status, recorded: row.actual, name: await page.locator("#name").inputValue() };
    t.diagnostic(JSON.stringify(actual));
    assert.match(oldReason, /换档缺值/);
    assert.deepEqual(actual, { phone: selected.data.basic.phone, reason: oldReason, status: "pending", recorded: selected.data.basic.phone, name: "本人修正" });
    await page.locator("#phone").fill("13900000001");
    await fill(connection, "blank");
    assert.equal(await page.locator("#phone").inputValue(), "13900000001");
    assert.equal(result(connection, "手机").status, "preserved");
  });
  test("R19 DOM 下一步前回读手工修正的必填项并清除已解决待办", async (t) => {
    const { page, connection } = await setup(t, minimal());
    await page.locator("form").evaluate((form) => {
      form.innerHTML = '<label>未知字段<input id="custom" required pattern="[0-9]+" value="abc"></label><button type="button" id="next">下一步</button>';
      window.nextClicks = 0; form.querySelector("button").onclick = () => window.nextClicks++;
    });
    await fill(connection, "blank");
    assert.equal(result(connection, "未知字段").status, "pending");
    await page.locator("#custom").fill("123");
    await connection.advance(false);
    const row = result(connection, "未知字段"), actual = { value: await page.locator("#custom").inputValue(), actual: row.actual, status: row.status, marked: await page.locator("#custom").getAttribute("data-super-offer-pending"), nextClicks: await page.evaluate(() => window.nextClicks) };
    t.diagnostic(JSON.stringify(actual));
    assert.deepEqual(actual, { value: "123", actual: "123", status: "preserved", marked: null, nextClicks: 1 });
  });
}

test("R18 DOM 迟到139ms校验恢复合法旧邮箱，其他字段继续且结果更新", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  const old = await page.locator("#email").inputValue();
  await page.locator("#email").evaluate((el) => el.addEventListener("input", () => {
    if (el.value.startsWith("later")) {
      window.startedAt = performance.now();
      setTimeout(() => { window.rejectedAt = performance.now(); el.setAttribute("aria-invalid", "true"); }, 139);
    } else el.removeAttribute("aria-invalid");
  }));
  const next = profile("切换档案");
  next.data.basic.email = "later@example.invalid";
  next.data.basic.github = "https://example.invalid/next";
  await connection.switchProfile(next, []);
  await fill(connection);
  const result = connection.results.find((item) => item.label === "邮箱");
  const actual = { old, after: await page.locator("#email").inputValue(), tail: await page.locator("#tail").inputValue(), status: result.status, reported: result.actual,
    marked: !!await page.locator("#email").getAttribute("data-super-offer-pending"), delay: await page.evaluate(() => window.rejectedAt - window.startedAt) };
  t.diagnostic(JSON.stringify(actual));
  assert.ok(actual.delay >= 130);
  assert.deepEqual({ ...actual, delay: undefined }, { old, after: old, tail: next.data.basic.github, status: "pending", reported: old, marked: true, delay: undefined });
});
test("R18 DOM 无value及同值单选精确点击匹配项并核对真实checked节点", async (t) => {
  const results = [];
  for (const sameValue of [false, true]) {
    const selected = profile(); selected.data.education = [];
    const { page, connection } = await setup(t, selected);
    await page.locator("form").evaluate((form, same) => {
      const value = same ? ' value="same"' : "";
      form.innerHTML = `<fieldset><legend>性别</legend><label>男<input id="male" name="gender" type="radio"${value}></label><label>女<input id="female" name="gender" type="radio"${value}></label></fieldset><button type="submit">最终提交申请</button>`;
    }, sameValue);
    const field = (await connection.inspect()).find((item) => item.type === "radio");
    await fill(connection);
    results.push({ sameValue, checked: await page.locator("input:checked").getAttribute("id"), status: connection.results.find((item) => item.fieldId === field.id).status });
  }
  t.diagnostic(JSON.stringify(results));
  assert.deepEqual(results, [{ sameValue: false, checked: "female", status: "filled" }, { sameValue: true, checked: "female", status: "filled" }]);
});
test("R18 DOM 非空无效必填项列待办且不覆盖，修正后解除标记", async (t) => {
  const selected = profile(); selected.data.education = [];
  const { page, connection } = await setup(t, selected);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>邮箱<input id="email" type="email" required value="invalid"></label><label>补充说明<textarea id="custom" required aria-invalid="true">网站原有内容</textarea></label><label>姓名<input id="name"></label><button type="submit">最终提交申请</button>';
  });
  await fill(connection, "blank");
  const snapshot = async () => ({
    fields: await page.locator("#email,#custom").evaluateAll((elements) => elements.map((el) => ({ value: el.value, marked: el.hasAttribute("data-super-offer-pending") }))),
    statuses: connection.results.filter((item) => ["邮箱", "补充说明"].includes(item.label)).map((item) => item.status),
    name: await page.locator("#name").inputValue(), submissions: await page.evaluate(() => window.submissions),
  });
  const before = await snapshot();
  t.diagnostic(JSON.stringify(before));
  assert.deepEqual(before, { fields: [{ value: "invalid", marked: true }, { value: "网站原有内容", marked: true }], statuses: ["pending", "pending"], name: selected.data.basic.name, submissions: 0 });
  await page.locator("#email").fill("manual@example.invalid");
  await page.locator("#custom").evaluate((el) => el.removeAttribute("aria-invalid"));
  await fill(connection, "blank");
  assert.deepEqual(await snapshot(), { fields: [{ value: "manual@example.invalid", marked: false }, { value: "网站原有内容", marked: false }], statuses: ["preserved", "preserved"], name: selected.data.basic.name, submissions: 0 });
});
test("R18 DOM 完成后原生延迟校验仍恢复旧值，不依赖一次固定等待", async (t) => {
  const selected = profile(); selected.data.education = [];
  const { page, connection } = await setup(t, selected);
  await page.locator("form").evaluate((form) => { form.innerHTML = '<label>邮箱<input id="email" type="email"></label><button type="submit">最终提交申请</button>'; });
  await fill(connection);
  const next = profile("后续档案"); next.data.education = []; next.data.basic.email = "later@example.invalid";
  await page.locator("#email").evaluate((el) => el.addEventListener("input", () => {if(!el.value.startsWith("later"))el.setCustomValidity("");}));
  await connection.switchProfile(next, []);
  await fill(connection);
  assert.equal(await page.locator("#email").inputValue(), next.data.basic.email);
  await page.locator("#email").evaluate((el) => el.setCustomValidity("站点稍后拒绝"));
  await until(() => connection.results.some((item) => item.label === "邮箱" && item.status === "pending"), "等待既有心跳复核原生校验");
  assert.equal(await page.locator("#email").inputValue(), selected.data.basic.email);
  assert.equal(connection.results.find((item) => item.label === "邮箱").actual, selected.data.basic.email);
});
test("R18 DOM 迟到校验不能覆盖用户手改、停止或换档后的现场", async (t) => {
  for (const change of ["manual", "stop", "profile", "navigation", "readonly", "login"]) {
    const selected = profile(); selected.data.education = [];
    const { page, connection } = await setup(t, selected);
    await page.locator("form").evaluate((form) => { form.innerHTML = '<label>邮箱<input id="email" type="email"></label><button type="submit">最终提交申请</button>'; });
    await fill(connection);
    const next = profile("待校验档案"); next.data.education = []; next.data.basic.email = "later@example.invalid";
    await connection.switchProfile(next, []);
    await fill(connection);
    if (change === "manual") await page.locator("#email").fill("manual@example.invalid");
    if (change === "stop") await connection.control("stop");
    if (change === "profile") await connection.switchProfile(profile("再次换档"), []);
    if (change === "readonly") await page.locator("#email").evaluate((el) => { el.readOnly = true; });
    if (change === "login") await page.locator("form").evaluate((form) => form.insertAdjacentHTML("beforeend", '<label>验证码<input></label><button type="button">登录</button>'));
    if (change === "navigation") {
      const generation = connection.generation;
      await page.evaluate(() => {location.hash="/another-application";});
      await until(() => connection.generation !== generation && !connection.context, "等待旧授权页面撤下");
    }
    const expected = change === "manual" ? "manual@example.invalid" : next.data.basic.email;
    await page.locator("#email").evaluate((el) => { window.postValidationInputs = 0; el.addEventListener("input",()=>window.postValidationInputs++); el.setAttribute("aria-invalid", "true"); });
    await connection.changed();
    assert.equal(await page.locator("#email").inputValue(), expected, change);
    assert.equal(await page.evaluate(()=>window.postValidationInputs), 0, change);
    if (change === "stop") assert.equal(connection.status, "stopped");
  }
});
test("R18 DOM 同值单选手改优先，歧义值和网站改选不得假报成功", async (t) => {
  const selected = profile(); selected.data.education = [];
  const { page, connection } = await setup(t, selected);
  const reset = async () => page.locator("form").evaluate((form) => { form.innerHTML = '<fieldset><legend>性别</legend><label>男<input id="male" name="gender" type="radio"></label><label>女<input id="female" name="gender" type="radio"></label></fieldset><button type="submit">最终提交申请</button>'; });
  await reset(); await fill(connection);
  await page.locator("#male").check();
  await fill(connection); await fill(connection, "blank");
  assert.ok(await page.locator("#male").isChecked());
  await reset();
  const ambiguous = profile("歧义档案"); ambiguous.data.education=[]; ambiguous.data.basic.gender="on";
  await connection.switchProfile(ambiguous, []); await fill(connection);
  assert.equal(await page.locator("input:checked").count(), 0);
  await reset();
  await page.locator("#female").evaluate((el)=>el.addEventListener("click",()=>{document.querySelector("#male").checked=true;}));
  await connection.switchProfile(selected, []);
  const field=(await connection.inspect()).find((item)=>item.type==="radio");
  await fill(connection);
  assert.equal(await page.locator("input:checked").count(), 0);
  assert.equal(connection.results.find((item)=>item.fieldId===field.id).status,"pending");
  assert.equal(await page.evaluate(()=>window.submissions),0);
});

test("R18 主动断开保留同次填写的逐项快照，同时撤销原网页写权限", async (t) => {
  const { page, connection, events } = await setup(t);
  const before = await fill(connection);
  // 仅保留整套测试共用的浏览器进程，实际关闭这个任务的页面会话。
  t.mock.method(browser, "close", async () => {});
  await connection.dispatch({ kind: "disconnect", runId: before.runId });
  const saved = events.filter((e) => e.event === "state" && e.state.status === "disconnected").at(-1)?.state;
  const actual = { before: before.results.length, after: saved.results.length, sameRun: saved.runId === before.runId, sameResults: JSON.stringify(saved.results) === JSON.stringify(before.results), active: !!connection.runId, overlay: await page.locator("#super-offer-controls").count() };
  t.diagnostic(JSON.stringify(actual));
  assert.ok(actual.before > 0);
  assert.deepEqual(actual, { before: before.results.length, after: before.results.length, sameRun: true, sameResults: true, active: false, overlay: 0 });
});

test("R18 已有超长中英文和表情原文留在网页，清单有摘要，尾部仍填写", async (t) => {
  const { page, connection } = await setup(t);
  const initial = "长".repeat(11995) + "😀".repeat(7) + "abcd";
  await page.locator("form").evaluate((form, text) => {
    form.innerHTML = '<label>姓名<textarea></textarea></label><label>现场留言<textarea></textarea></label><label>GitHub<input id="tail"></label>';
    for (const el of form.querySelectorAll("textarea")) el.value = text;
  }, initial);
  const { results } = await fill(connection, "blank");
  const actual = { preserved: await page.locator("textarea").evaluateAll((list, text) => list.every((el) => el.value === text), initial), lengths: results.slice(0, 2).map((r) => r.actual.length), summaries: results.slice(0, 2).map((r) => /截取|摘要|仅显示|省略/.test(r.actual + r.reason)), statuses: results.slice(0, 2).map((r) => r.status), tail: await page.locator("#tail").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.ok(actual.lengths.every((size) => size > 0 && size <= 12000));
  assert.deepEqual({ ...actual, lengths: [] }, { preserved: true, lengths: [], summaries: [true, true], statuses: ["preserved", "preserved"], tail: profile().data.basic.github });
});

test("R18 上一项触发表单沿用同一控件改题，自动填写不把本人姓名写到联系人", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>性别<select><option value=""></option><option>女</option></select></label><label id="question"><span>姓名</span><input id="conditional"></label><label>GitHub<input id="tail"></label>';
    form.querySelector("select").addEventListener("change", () => { form.querySelector("#question span").textContent = "紧急联系人姓名"; });
  });
  const { results } = await fill(connection);
  const result = results.find((r) => r.label === "紧急联系人姓名");
  const actual = { value: await page.locator("#conditional").inputValue(), status: result?.status, path: result?.path || null, tail: await page.locator("#tail").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { value: "", status: "pending", path: null, tail: profile().data.basic.github });
});

for (const automatic of [false, true]) {
  test("R18 合法下一步延迟六百毫秒后仍在同岗，并可继续填写 " + (automatic ? "自动" : "手动"), async (t) => {
    const { page, connection } = await setup(t, profile(), "/#/jobs/fixture/step/1");
    await page.locator("form").evaluate((form) => {
      form.innerHTML = '<label>姓名<input></label><button type="button">下一步</button>';
      form.querySelector("button").onclick = () => setTimeout(() => {
        location.hash = "/jobs/fixture/step/2";
        form.innerHTML = '<label>GitHub<input id="tail"></label><button type="submit">最终提交申请</button>';
      }, 600);
    });
    const first = connection.documentId;
    if (automatic) { await connection.fill("full", true); await connection.job; }
    else { await fill(connection); await connection.advance(false); }
    await page.waitForURL("**/step/2");
    await until(() => (!connection.context && connection.message.includes("离开")) ||
      connection.context && connection.documentId !== first, "应识别实际发生的慢跨步");
    if (!automatic && connection.context) await fill(connection);
    if (automatic && connection.context) await until(async () => !!await page.locator("#tail").inputValue(), "自动填写应接续");
    const actual = { mounted: !!connection.context, value: await page.locator("#tail").inputValue(), final: await page.evaluate(() => window.submissions) };
    t.diagnostic(JSON.stringify(actual));
    assert.deepEqual(actual, { mounted: true, value: profile().data.basic.github, final: 0 });
  });
}

test("R18 表内真实章节锚点保留浮框、归属和任务，非表单目标仍撤权", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  const original = connection.documentId, generation = connection.generation;
  await page.locator("form").evaluate((form) => {
    form.insertAdjacentHTML("afterbegin", '<a href="#education">教育章节</a><a href="#outside">表外页面</a>');
    form.insertAdjacentHTML("afterend", '<section id="outside">其他页面</section>');
  });
  await page.getByRole("link", { name: "教育章节" }).click();
  await page.waitForURL("**/#education");
  const active = (await connection.inspect().catch(() => [])).find((f) => f.path === "basic.name");
  const inside = { panel: await page.locator("#super-offer-controls").count(), same: original === connection.documentId && generation === connection.generation, owned: active?.owned || false };
  await page.getByRole("link", { name: "表外页面" }).click();
  await page.waitForURL("**/#outside");
  await until(() => !connection.context, "不把表外目标当作申请表章节");
  const actual = { ...inside, outside: !!connection.context };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { panel: 1, same: true, owned: true, outside: false });
});

test("R18 不依赖岗位网址格式，慢的站内整页下一步仍能继续", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input></label><button type="button">下一步</button>';
    form.querySelector("button").onclick = () => setTimeout(() => { location.href = "/step2?flow=synthetic"; }, 680);
  });
  await fill(connection);
  const before = connection.documentId;
  await connection.advance(false);
  await page.waitForURL("**/step2?flow=synthetic");
  await until(() => (!connection.context && connection.message.includes("离开")) || connection.context && connection.documentId !== before, "等候新步骤");
  if (connection.context) await fill(connection);
  const actual = { mounted: !!connection.context, tail: await page.locator("#tail").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { mounted: true, tail: profile().data.basic.github });
});

test("等待下一步时本人用地址栏打开同站另一岗位仍撤权", async (t) => {
  const { page, connection } = await setup(t, profile(), "/#/jobs/a/step/1");
  await page.locator("form").evaluate((form) => { form.innerHTML = '<label>姓名<input></label><button type="button">下一步</button>'; });
  await connection.advance(false);
  await page.goto(server.url + "/#/jobs/b/step/2");
  await until(() => !connection.context && connection.message.includes("离开"), "地址栏另选申请不能接入旧流程");
  assert.equal(await page.locator("input").inputValue(), "");
  assert.equal(await page.locator("#super-offer-controls").count(), 0);
});

test("R18 相邻 网站脚本把下一步导向另一岗位，浮框撤下且新表不写入", async (t) => {
  const routes = [
    ["/#/jobs/a/step/1", "/#/jobs/b/step/2"],
    ["/campus/position/101/detail", "/campus/position/202/detail"],
    ["/recruit/e/#/official/trainee/job-info/33086", "/recruit/e/#/official/trainee/job-info/33087"],
    ["/apply?job_id=post-a&step=1", "/apply?jobId=post-b&step=2"],
    ["/ats/#/apply?positionId=role-a&step=1", "/ats/#/apply?positionId=role-b&step=2"],
    ["/apply?jobCode=A42631&batch=synthetic", "/apply?job_code=B99771&batch=synthetic"],
  ];
  const observed = [];
  for (const [source, destination] of routes) {
    const { page, connection } = await setup(t, profile(), source);
    const before = connection.documentId;
    await page.locator("form").evaluate((form, path) => {
      form.innerHTML = '<label>姓名<input></label><button type="button">下一步</button>';
      form.querySelector("button").onclick = () => setTimeout(() => {
        history.pushState({}, "", path);
        form.innerHTML = '<label>GitHub<input id="other-job"></label><button type="submit">最终提交申请</button>';
      }, 350);
    }, destination);
    await connection.fill("full", true);
    await connection.job;
    await page.waitForURL((url) => url.href === new URL(destination, server.url).href);
    await until(async () => !connection.context && connection.message.includes("离开") ||
      connection.documentId !== before && !!await page.locator("#other-job").inputValue(), "等候脚本切岗后的实际页面");
    observed.push({ mounted: !!connection.context, panel: await page.locator("#super-offer-controls").count(),
      value: await page.locator("#other-job").inputValue(), submitted: await page.evaluate(() => window.submissions) });
  }
  t.diagnostic(JSON.stringify({ routes: observed }));
  assert.deepEqual(observed, routes.map(() => ({ mounted: false, panel: 0, value: "", submitted: 0 })));
});

test("R18 相邻 同一岗位经无编号中间步骤仍正常填写，再转另一岗位才撤权", async (t) => {
  const { page, connection } = await setup(t, profile(), "/apply?positionId=stable-a");
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input></label><button id="next" type="button">下一步</button>';
    form.querySelector("button").onclick = () => setTimeout(() => {
      history.pushState({}, "", "/generic-stage");
      form.innerHTML = '<label>GitHub<input id="tail"></label><button id="continue" type="button">下一步</button>';
      form.querySelector("button").onclick = () => setTimeout(() => {
        history.pushState({}, "", "/jobs/different-b/step/3");
        form.innerHTML = '<label>姓名<input id="other-job"></label><button type="submit">最终提交申请</button>';
      }, 360);
    }, 360);
  });
  await fill(connection);
  const first = connection.documentId;
  await connection.advance(false);
  await page.waitForURL("**/generic-stage");
  await until(() => connection.context && first !== connection.documentId, "无标识的站点下一步仍可处理");
  await fill(connection);
  const generic = await page.locator("#tail").inputValue(), prior = connection.documentId;
  await connection.fill("full", true);
  await connection.job;
  await page.waitForURL("**/jobs/different-b/step/3");
  await until(async () => !connection.context && connection.message.includes("离开") ||
    prior !== connection.documentId && !!await page.locator("#other-job").inputValue(), "无编号中间步骤不得抹去已选岗位");
  const actual = { generic, other: await page.locator("#other-job").inputValue(), panel: await page.locator("#super-offer-controls").count() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { generic: profile().data.basic.github, other: "", panel: 0 });
});

test("同岗在路径与岗位查询参数间切换仍继续，一般批次和表单记录号可变化", async (t) => {
  const paths = [
    ["/campus/position/101/detail?jobCode=A1", "/jobs/apply?job_id=101&jobCode=A1&batchId=second"],
    ["/apply?batchId=first&id=form-1", "/apply?batchId=second&id=form-2"],
  ];
  for (const [source, destination] of paths) {
    const { page, connection } = await setup(t, profile(), source);
    const original = connection.documentId;
    await page.locator("form").evaluate((form, path) => {
      form.innerHTML = '<label>姓名<input></label><button type="button">下一步</button>';
      form.querySelector("button").onclick = () => setTimeout(() => {
        history.pushState({}, "", path);
        form.innerHTML = '<label>GitHub<input id="tail"></label><button type="submit">最终提交申请</button>';
      }, 320);
    }, destination);
    await connection.fill("full", true);
    await connection.job;
    await page.waitForURL((url) => url.href === new URL(destination, server.url).href);
    await until(async () => connection.documentId !== original && !!await page.locator("#tail").inputValue(), "已确认本岗步骤应填写尾项");
    assert.equal(await page.locator("#tail").inputValue(), profile().data.basic.github);
    assert.equal(await page.evaluate(() => window.submissions), 0);
  }
});

test("岗位位于片段路由时，旧表单中碰巧有同名锚点也不能丢掉岗位地址", async (t) => {
  const { page, connection } = await setup(t, profile(), "/#/jobs/role-a");
  await connection.inspect(true);
  await page.locator("#education").evaluate((el) => el.insertAdjacentHTML("beforebegin", '<a href="#education">切离岗位路由</a>'));
  await page.getByRole("link", { name: "切离岗位路由" }).click();
  await until(() => !connection.context && connection.message.includes("离开"), "普通锚点不得继承已经失去的岗位路由");
  assert.equal(await page.locator("#super-offer-controls").count(), 0);
});

test("恢复历史清单保留旧版合法的长英文原文，新识别的页面值才取摘要", async (t) => {
  const { page, connection } = await setup(t);
  const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
  const previous = { fieldId: "old", documentId: "old-document", label: "既有记录", status: "preserved", actual: "a".repeat(12001), reason: "旧版确认", url: server.url };
  await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles: [], previousResults: [previous], autoAdvance: false });
  await page.locator("#answer").evaluate((el) => { el.value = "a".repeat(12001); });
  const { results } = await fill(connection, "blank");
  assert.equal(results.find((r) => r.fieldId === "old").actual, previous.actual);
  const current = results.find((r) => r.label === "为何选择此岗位");
  assert.ok(current.actual.length <= 12000);
  assert.match(current.actual, /仅显示/);
});

test("R18 替换确认跨刷新或换档或更换已有简历后不能把文件交给浏览器", async (t) => {
  const { page, connection } = await setup(t, await withTestAttachment(t, "synthetic A"));
  const read = async () => (await connection.inspect(true)).find((f) => f.type === "file");
  const request = async (field) => connection.dispatch({ kind: "upload", runId: connection.runId, fieldId: field.id, fieldToken: field.fieldToken, confirmed: true }).then(() => "sent", (e) => e.code);
  const count = () => page.locator("#resume").evaluate((el) => el.files.length);
  const first = await read(), firstDoc = connection.documentId;
  await page.reload();
  await until(() => connection.context && connection.documentId !== firstDoc, "等待新文档");
  assert.equal((await read()).id, first.id);
  const refresh = await request(first), afterRefresh = await count();
  const beforeSwitch = await read(), next = await withTestAttachment(t, "synthetic B");
  next.id = "合成乙";
  await connection.switchProfile(next, []);
  const switched = await request(beforeSwitch);
  await page.locator("#resume").evaluate((el) => {
    el.parentElement.insertAdjacentHTML("afterend", '<a id="prior-material" href="/old.pdf">原有简历.pdf</a>');
  });
  const beforeLink = await read();
  await page.locator("#prior-material").evaluate((el) => { el.setAttribute("href", "/another.pdf"); });
  const linkChanged = await request(beforeLink);
  const missingToken = await request({ id: beforeLink.id });
  const beforeCurrent = await count(), valid = await request(await read());
  const actual = { refresh, afterRefresh, switched, linkChanged, missingToken, beforeCurrent, valid, content: await page.locator("#resume").evaluate((el) => el.files[0]?.text()) };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { refresh: "STALE_TASK", afterRefresh: 0, switched: "STALE_TASK", linkChanged: "STALE_TASK", missingToken: "STALE_TASK", beforeCurrent: 0, valid: "sent", content: "%PDF-1.7\nsynthetic B" });
});

test("R18 本机已读入配套简历、送往网站前已有附件变更时撤销替换", async (t) => {
  const { page, connection } = await setup(t, await withTestAttachment(t));
  await page.locator("#resume").evaluate((el) => {
    el.parentElement.insertAdjacentHTML("afterend", '<a href="/prior.pdf">原简历.pdf</a>');
    window.changes = 0;
    el.addEventListener("change", () => window.changes++);
  });
  const field = (await connection.inspect(true)).find((f) => f.type === "file");
  const evaluate = connection.evaluate.bind(connection);
  let inspections = 0;
  t.mock.method(connection, "evaluate", async (method, packet) => {
    if (method === "uploadTarget" && ++inspections === 2)
      await page.getByRole("link").evaluate((el) => { el.href = "/new-other.pdf"; });
    return evaluate(method, packet);
  });
  const result = await connection.dispatch({ kind: "upload", runId: connection.runId, fieldId: field.id, fieldToken: field.fieldToken, confirmed: true }).then(() => "sent", (e) => e.code);
  const actual = { result, files: await page.locator("#resume").evaluate((el) => el.files.length), changes: await page.evaluate(() => window.changes) };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { result: "STALE_TASK", files: 0, changes: 0 });
});
test("PR2 停止后按钮、草稿、草稿保存和继续均不能重新写，重选可另起任务", async (t) => {
  const { page, connection } = await setup(t);
  const field = (await connection.inspect(true)).find((f) => f.label === "为何选择此岗位");
  const runId = connection.runId;
  await panelClick(page, connection, "stop");
  await until(() => connection.status === "stopped", "网页停止按钮应结束任务");
  const capture = (operation) => operation.catch((error) => error.code);
  await capture(connection.dispatch({ kind: "draft", runId, fieldId: field.id, fieldToken: field.fieldToken, value: "合成建议" }));
  await capture(connection.dispatch(advanceCommand(connection, true)));
  await capture(connection.control("resume", runId));
  await connection.job;
  const actual = { draft: await page.locator("#answer").inputValue(), name: await page.locator("#name").inputValue(), saved: await page.evaluate(() => window.saved), status: connection.status };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { draft: "", name: "", saved: 0, status: "stopped" });
  await panelClick(page, connection, "fill");
  await connection.job;
  assert.equal(await page.locator("#name").inputValue(), "");
  const { id: targetId } = (await connection.listTargets()).find((target) => connection.targets.get(target.id) === page);
  await connection.select({ targetId, runId: crypto.randomUUID(), profile: profile(), profiles: [], autoAdvance: false });
  await connection.control("pause");
  await connection.control("resume");
  await connection.job;
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
});

test("PR2 换档校验失败恢复原内容并回读，同页后项继续", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  const first = await page.locator("#email").inputValue();
  const next = profile("合成乙");
  next.data.basic.email = "不合法邮箱";
  next.data.basic.github = "https://example.invalid/new";
  await connection.switchProfile(next, [{ id: next.id, name: next.name }]);
  const { results } = await fill(connection);
  const result = results.find((r) => r.label === "邮箱");
  const actual = { first, after: await page.locator("#email").inputValue(), report: result.actual, status: result.status, valid: await page.locator("#email").evaluate((el) => el.validity.valid), tail: await page.locator("#tail").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { first: "fixture@example.invalid", after: first, report: first, status: "pending", valid: true, tail: next.data.basic.github });
});

test("PR2 同标签切换到另一岗位的片段路由后必须重选", async (t) => {
  const { page, connection } = await setup(t, profile(), "/#/applications/job-a");
  const previous = connection.generation;
  await page.locator("form").evaluate((form) => form.insertAdjacentHTML("afterbegin", '<a href="#/applications/job-b">另一个岗位</a>'));
  await page.getByRole("link", { name: "另一个岗位" }).click();
  await until(() => connection.generation !== previous && (connection.context || connection.message.includes("离开")), "等待标签页切换岗位");
  await fill(connection);
  const actual = { route: new URL(page.url()).hash, mounted: !!connection.context, panel: await page.locator("#super-offer-controls").count(), name: await page.locator("#name").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { route: "#/applications/job-b", mounted: false, panel: 0, name: "" });
});

test("PR2 已确认的下一步允许同岗片段跨步，未跳转的按钮不授权以后访问别的岗位", async (t) => {
  const { page, connection } = await setup(t, profile(), "/#/jobs/fixture/step/1");
  await page.locator("#name").fill("本人输入");
  await page.locator("#next").evaluate((old) => {
    const next = old.cloneNode(true);
    old.replaceWith(next);
    next.onclick = () => { location.hash = "/jobs/fixture/step/2"; };
  });
  const firstDocument = connection.documentId;
  const stepError = await connection.advance(false).then(() => null, (error) => error.code);
  await until(() => connection.context && firstDocument !== connection.documentId, "同岗下一步应重新挂载");
  await fill(connection);
  const sameJob = await page.locator("#tail").inputValue();
  const kept = await page.locator("#name").inputValue();
  await page.locator("#next").evaluate((button) => {
    button.onclick = () => {};
    button.insertAdjacentHTML("afterend", '<a href="/other-job">查看别的岗位</a>');
  });
  await connection.advance(false);
  const before = connection.generation;
  await page.getByRole("link", { name: "查看别的岗位" }).click();
  await until(() => connection.generation !== before && (connection.context || connection.message.includes("离开")), "等候新岗位");
  await fill(connection);
  const actual = { stepError, sameJob, kept, otherJob: await page.locator("#name").inputValue(), panels: await page.locator("#super-offer-controls").count(), submitted: await page.evaluate(() => window.submissions) };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { stepError: null, sameJob: profile().data.basic.github, kept: "本人输入", otherJob: "", panels: 0, submitted: 0 });
});

test("PR2 网页稍后拒绝换档值时恢复合法旧值，首次不合法的空字段保持空白", async (t) => {
  const firstProfile = profile();
  firstProfile.data.basic.email = "无效";
  const { page, connection } = await setup(t, firstProfile);
  await fill(connection);
  const initiallyEmpty = await page.locator("#email").inputValue();
  const firstDocument = connection.documentId;
  await page.reload();
  await until(() => connection.context && firstDocument !== connection.documentId, "重新打开同一表单");
  const valid = profile("已确认档案");
  await connection.switchProfile(valid, []);
  await fill(connection);
  const next = profile("换档");
  next.data.basic.email = "later@example.invalid";
  await page.locator("#email").evaluate((el) => el.addEventListener("input", () => {
    if (el.value.startsWith("later")) setTimeout(() => el.setAttribute("aria-invalid", "true"), 5);
    else el.removeAttribute("aria-invalid");
  }));
  await connection.switchProfile(next, []);
  const { results } = await fill(connection);
  const report = results.find((item) => item.documentId === connection.documentId && item.label === "邮箱");
  const actual = { initiallyEmpty, after: await page.locator("#email").inputValue(), status: report.status, reported: report.actual, marked: !!await page.locator("#email").getAttribute("data-super-offer-pending") };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { initiallyEmpty: "", after: valid.data.basic.email, status: "pending", reported: valid.data.basic.email, marked: true });
});

test("PR2 无匹配的空字段网页标红并列待办，有值字段和后续可填项保留", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("#answer").evaluate((el) => el.parentElement.insertAdjacentHTML("afterend", '<label>补充情况<textarea id="has-value">网页原有内容</textarea></label>'));
  const result = await fill(connection, "blank");
  const pending = result.results.find((r) => r.label === "为何选择此岗位");
  const actual = { status: pending.status, mark: !!await page.locator("#answer").getAttribute("data-super-offer-pending"), outline: await page.locator("#answer").evaluate((el) => getComputedStyle(el).outlineColor), preserved: await page.locator("#has-value").inputValue(), preservedMark: await page.locator("#has-value").getAttribute("data-super-offer-pending"), tail: await page.locator("#tail").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { status: "pending", mark: true, outline: "rgb(198, 40, 40)", preserved: "网页原有内容", preservedMark: null, tail: profile().data.basic.github });
  await page.locator("#answer").fill("本人已补齐");
  const again = await fill(connection, "blank");
  assert.equal(again.results.find((r) => r.fieldId === pending.fieldId).status, "preserved");
  assert.equal(await page.locator("#answer").getAttribute("data-super-offer-pending"), null);
});

test("PR2 刷新重用字段编号或站点就地改题时拒绝旧草稿，重新检查后可写", async (t) => {
  const { page, connection } = await setup(t);
  const draft = (field, value) => connection.dispatch({ kind: "draft", runId: connection.runId, fieldId: field.id, fieldToken: field.fieldToken, value });
  const question = async () => (await connection.inspect(true)).find((f) => f.type === "textarea");
  const old = await question();
  await page.reload();
  await until(() => connection.context && connection.status === "paused", "刷新后重新挂载");
  const fresh = await question();
  assert.equal(old.id, fresh.id);
  const refreshError = await draft(old, "刷新前的答案").then(() => null, (error) => error.code);
  const refreshValue = await page.locator("#answer").inputValue();
  const current = await question();
  await page.locator("#answer").evaluate((el) => { el.parentElement.firstChild.textContent = "你如何验证项目"; });
  const relabelError = await draft(current, "旧题答案").then(() => null, (error) => error.code);
  const relabelValue = await page.locator("#answer").inputValue();
  await draft(await question(), "当前题的合成答案");
  const actual = { refreshError, refreshValue, relabelError, relabelValue, latest: await page.locator("#answer").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { refreshError: "STALE_TASK", refreshValue: "", relabelError: "STALE_TASK", relabelValue: "", latest: "当前题的合成答案" });
});

test("PR2 切到失效目标失败时撤销旧页写入权限", async (t) => {
  const { page, connection } = await setup(t);
  const runId = connection.runId, failedRun = crypto.randomUUID();
  await assert.rejects(connection.select({ targetId: "已关闭的目标", runId: failedRun, profile: profile(), profiles: [] }));
  await connection.dispatch({ kind: "fill", runId, mode: "full" }).catch(() => {});
  await connection.job;
  const actual = { active: !!connection.runId, mounted: !!connection.context, panel: await page.locator("#super-offer-controls").count(), name: await page.locator("#name").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { active: false, mounted: false, panel: 0, name: "" });
  const state = await connection.dispatch({ kind: "unselect", runId: failedRun });
  assert.equal(state.connected, true);
  const target = (await connection.listTargets()).find((t) => connection.targets.get(t.id) === page);
  await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles: [], autoAdvance: false });
  await assert.rejects(connection.dispatch({ kind: "unselect", runId }), { code: "STALE_TASK" });
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
});

test("PR2 草稿确认到达后、实际写入前改题也不落入新字段", async (t) => {
  const { page, connection } = await setup(t);
  const answer = (await connection.inspect(true)).find((f) => f.type === "textarea");
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, data) => {
    if (method === "write") await page.locator("#answer").evaluate((el) => { el.parentElement.firstChild.textContent = "新的问题"; });
    return evaluate(method, data);
  });
  const error = await connection.dispatch({ kind: "draft", runId: connection.runId, fieldId: answer.id, fieldToken: answer.fieldToken, value: "旧的合成回答" }).then(() => null, (e) => e.code);
  const actual = { error, answer: await page.locator("#answer").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { error: "STALE_TASK", answer: "" });
});

test("PR2 停止后到达的最终页检查不能把已停止改回等待", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((el) => { el.innerHTML = '<label>姓名<input></label><button type="submit">最终投递</button>'; });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, data) => {
    const result = await evaluate(method, data);
    if (method === "action" && data.action === "next") { entered.resolve(); await release.promise; }
    return result;
  });
  await connection.fill("full", true);
  await entered.promise;
  await connection.control("stop");
  release.resolve();
  await connection.job;
  const actual = { status: connection.status, submitted: await page.evaluate(() => window.submissions) };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { status: "stopped", submitted: 0 });
});

test("PR2 下一步回执未返回时本人点击其他岗位，不继承自动跨页许可", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("#name").fill("本人输入");
  await page.locator("#next").evaluate((old) => {
    const button = old.cloneNode(true);
    old.replaceWith(button);
    button.insertAdjacentHTML("afterend", '<a href="/other-application">另一个岗位</a>');
  });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, data) => {
    const result = await evaluate(method, data);
    if (method === "action" && data.action === "next") { entered.resolve(); await release.promise; }
    return result;
  });
  const advance = connection.advance(false);
  await entered.promise;
  const original = connection.generation;
  await page.getByRole("link", { name: "另一个岗位" }).click();
  release.resolve();
  await advance;
  await until(() => connection.generation !== original && (connection.context || connection.message.includes("离开")), "等候跳转至其他岗位");
  await fill(connection);
  const actual = { mounted: !!connection.context, name: await page.locator("#name").inputValue() };
  t.diagnostic(JSON.stringify(actual));
  assert.deepEqual(actual, { mounted: false, name: "" });
});
async function panelNodes(connection) {
  const { root } = await connection.session.send("DOM.getDocument", { depth: -1, pierce: true });
  const nodes = [];
  const visit = (node) => {
    nodes.push(node);
    for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) visit(child);
  };
  visit(root);
  return nodes;
}
async function panelClick(page, connection, command) {
  const point = await connection.evaluate("controlPoint", command);
  assert.ok(point, `面板按钮 ${command} 应可见`);
  assert.ok(point.x > 0 && point.y > 0 && point.x < page.viewportSize().width && point.y < page.viewportSize().height);
  await page.mouse.click(point.x, point.y);
}
async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
}
async function chooseLastProfile(page, connection, events, count = 1) {
  await panelClick(page, connection, "profile");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await until(() => events.filter((e) => e.event === "profile").length === count, "原生下拉选择应发送换档请求");
  return events.filter((e) => e.event === "profile").at(-1);
}
const formilyField = (key, title, control = '<input class="ud__native-input">', required = true) =>
  `<div id="formily-item-${key}" class="ud-formily-item" data-test="${key}"><div class="ud-formily-item-label">${title}${required ? '<span class="ud-formily-item-asterisk">*</span>' : ""}</div><div class="ud-formily-item-control"><label class="ud__input-input-wrap"><div>${control}</div></label></div></div>`;
const formilySelect = (value) =>
  `<div class="ud__select"><span class="ud__select__selector__selectItem">${value}</span><span><input type="search" class="ud__select__selector__search__input"></span></div>`;
const formilyCard = (content) =>
  `<div class="apply-form-array-card__fixture"><div class="apply-form-array-card-content__fixture">${content}</div></div>`;
const formilyModule = (title, content) =>
  `<div class="applyFormModuleWrapper-windows"><div class="applyFormModuleWrapper-left"><div class="applyFormModuleWrapper-title"><p class="applyFormModuleWrapper-text sofiaBold">${title}</p></div></div><div class="applyFormModuleWrapper-right">${content}</div></div>`;
const formilyFixture = () =>
  formilyModule("基本信息", formilyField("name", "姓名") + formilyField("email", "邮箱", '<input class="ud__native-input" value="website@example.invalid">') +
    formilyField("phone", "手机号", formilySelect("+86") + '<input type="tel" class="ud__native-input">') +
    formilyField("identity", "个人证件", formilySelect("居民身份证") + '<input class="ud__native-input">')) +
  formilyModule("教育经历", formilyCard(formilyField("school", "学校") + formilyField("major", "专业")) +
    formilyCard(formilyField("school", "学校") + formilyField("major", "专业"))) +
  formilyModule("项目经历", formilyCard(formilyField("project_name", "项目名称", '<input class="ud__native-input" value="网站已有项目">') +
    formilyField("project_role", "项目角色", undefined, false) + formilyField("date_range", "起止时间", '<input readonly placeholder="开始日期"><input readonly placeholder="结束日期">'))) +
  formilyField("consent", "同意隐私协议", '<input type="checkbox">') + '<button type="submit">最终提交申请</button>';

test("已观察的Formily局部标题与模块卡片识别姓名学校项目角色，重复ID不串经历", async (t) => {
  const selected = profile();
  selected.data.projects = [{ name: "合成项目", role: "合成项目角色" }];
  const { page, connection } = await setup(t, selected);
  await page.locator("form").evaluate((form, html) => { form.innerHTML = html; }, formilyFixture());
  const fields = await connection.inspect();
  assert.equal(fields.length, 15);
  assert.equal(fields.find((field) => field.label === "姓名*").path, "basic.name");
  assert.deepEqual(fields.filter((field) => field.label === "学校*").map((field) => [field.section, field.path]),
    [["教育经历", "education.0.school"], ["教育经历", "education.1.school"]]);
  assert.equal(fields.find((field) => field.label === "项目角色").path, "projects.0.role");
  assert.equal(fields.find((field) => field.label === "项目角色").required, false);
  assert.ok(fields.every((field) => !field.label.includes("居民身份证") && !field.label.includes("网站已有项目")));
  await panelClick(page, connection, "fill");
  await until(() => connection.status === "waiting", "网页面板应完成合成控件填写");
  assert.equal(await page.locator('[data-test="name"] input').inputValue(), "合成甲");
  assert.deepEqual(await page.locator('[data-test="school"] input').evaluateAll((elements) => elements.map((el) => el.value)), ["样本大学", "样本研究院"]);
  assert.equal(await page.locator('[data-test="project_role"] input').inputValue(), "合成项目角色");
  assert.equal(await page.locator('[data-test="project_name"] input').inputValue(), "网站已有项目");
  assert.equal(await page.locator('[data-test="email"] input').inputValue(), "website@example.invalid");
  await page.locator('[data-test="school"] input').nth(1).fill("本人修正学校");
  await panelClick(page, connection, "blank");
  await until(() => connection.status === "waiting", "补充填写应完成");
  await connection.job;
  assert.equal(await page.locator('[data-test="school"] input').nth(1).inputValue(), "本人修正学校");
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("Formily国家区号和证件筛选框只读选中值，复合日期只读字段与协议不写", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form, html) => { form.innerHTML = html; }, formilyFixture());
  await page.locator('[data-test="school"] input').first().evaluate((el) => { el.readOnly = true; el.value = "官网只读学校"; });
  const fields = await connection.inspect();
  const filters = fields.filter((field) => field.type === "custom-select");
  assert.deepEqual(filters.map((field) => [field.value, field.path]), [["+86", null], ["居民身份证", null]]);
  assert.equal(fields.filter((field) => field.type === "composite").length, 2);
  await connection.fill("full", true);
  await connection.job;
  assert.equal(await page.locator('[data-test="phone"] input[type="tel"]').inputValue(), "13900000000");
  assert.equal(await page.locator('[data-test="school"] input').first().inputValue(), "官网只读学校");
  for (const item of filters) {
    const field = (await connection.inspect(true)).find((f) => f.id === item.id);
    await connection.applyDraft(field.id, "不能写入的合成资料", field.fieldToken);
  }
  assert.deepEqual(await page.locator('.ud__select__selector__search__input').evaluateAll((elements) => elements.map((el) => el.value)), ["", ""]);
  assert.deepEqual(await page.locator('.ud__select__selector__selectItem').allTextContents(), ["+86", "居民身份证"]);
  assert.deepEqual(await page.locator('[data-test="date_range"] input').evaluateAll((elements) => elements.map((el) => el.value)), ["", ""]);
  assert.equal(await page.locator('[data-test="consent"] input').isChecked(), false);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("Formily第一条未识别也不移动第二条索引，嵌套或缺模块卡片不猜", async (t) => {
  const { page, connection } = await setup(t);
  const html = formilyModule("教育经历", formilyCard(formilyField("unknown", "未支持的资料")) +
    formilyCard(formilyField("school", "学校") + formilyCard(formilyField("nested_school", "学校")))) +
    formilyCard(formilyField("orphan_school", "学校")) + '<button type="submit">最终提交</button>';
  await page.locator("form").evaluate((form, markup) => { form.innerHTML = markup; }, html);
  const schools = (await connection.inspect()).filter((field) => field.label === "学校*");
  assert.deepEqual(schools.map((field) => field.path), ["education.1.school", null, null]);
  await fill(connection);
  assert.equal(await page.locator('[data-test="school"] input').inputValue(), "样本研究院");
  assert.equal(await page.locator('[data-test="nested_school"] input').inputValue(), "");
  assert.equal(await page.locator('[data-test="orphan_school"] input').inputValue(), "");
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("Formily字段标题只归当前控件，父项不吞子项标题或值", async (t) => {
  const { page, connection } = await setup(t);
  const html = formilyField("parent", "个人证件", formilyField("name", "姓名") +
    formilyField("ambiguous", "开始时间", '<input class="ud__native-input"><input class="ud__native-input">'));
  await page.locator("form").evaluate((form, markup) => { form.innerHTML = markup; }, html);
  const fields = await connection.inspect();
  assert.deepEqual(fields.map((field) => field.label), ["姓名*", "开始时间*", "开始时间*"]);
  assert.equal(fields[0].path, "basic.name");
  assert.ok(fields.slice(1).every((field) => field.path === null && field.type === "composite"));
  await fill(connection);
  assert.equal(await page.locator('[data-test="name"] input').inputValue(), "合成甲");
  assert.deepEqual(await page.locator('[data-test="ambiguous"] input').evaluateAll((elements) => elements.map((el) => el.value)), ["", ""]);
});

test("Formily必填只认本字段可见星号，空值和复合日期阻止下一步但不冒填", async (t) => {
  const selected = profile();
  selected.data.basic.name = "";
  const { page, connection } = await setup(t, selected);
  const html = formilyField("name", "姓名") + formilyField("role", "项目角色", undefined, false) +
    formilyField("email", "邮箱") + formilyField("parent", "父项", formilyField("note", "备注", undefined, false)) +
    formilyField("date", "起止时间", '<input><input>') + '<button type="button" id="next">下一步</button><button type="submit">最终提交申请</button>';
  await page.locator("form").evaluate((form, markup) => {
    form.innerHTML = markup;
    form.querySelector('[data-test="email"] .ud-formily-item-asterisk').style.display = "none";
    window.nextClicks = 0;
    form.querySelector("#next").onclick = () => window.nextClicks++;
  }, html);
  const fields = await connection.inspect();
  const name = fields.find((field) => field.label === "姓名*");
  assert.equal(name.required, true);
  assert.equal(name.valid, false);
  assert.equal(await page.locator('[data-test="name"] input').evaluate((el) => el.required), false);
  assert.equal(fields.find((field) => field.label === "项目角色").required, false);
  assert.equal(fields.find((field) => field.label === "邮箱*").required, false);
  assert.equal(fields.find((field) => field.label === "备注").required, false);
  assert.ok(fields.filter((field) => field.type === "composite").every((field) => field.required && !field.valid && field.path === null));
  await connection.fill("full", true);
  await connection.job;
  assert.equal(await page.evaluate(() => nextClicks), 0);
  assert.deepEqual(await page.locator('[data-test="date"] input').evaluateAll((elements) => elements.map((el) => el.value)), ["", ""]);
  assert.match(connection.message, /必填校验未完成/);
  await page.locator('[data-test="name"] input').fill("本人补全");
  await page.locator('[data-test="date"] input').nth(0).fill("2020-09");
  await page.locator('[data-test="date"] input').nth(1).fill("2024-06");
  await connection.advance();
  assert.equal(await page.evaluate(() => nextClicks), 1);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("ATSX意向城市内部搜索不映射或写入，搜索词不算选择也不放行必填", async (t) => {
  const { page, connection } = await setup(t);
  const html = formilyField("city", "意向城市", '<div class="atsx-select-selection atsx-select-selection--multiple" role="combobox"><input type="text" class="atsx-select-search__field"></div>') +
    '<button type="button" id="next">下一步</button><button type="submit">最终提交申请</button>';
  await page.locator("form").evaluate((form, markup) => {
    form.innerHTML = markup;
    window.nextClicks = 0;
    form.querySelector("#next").onclick = () => window.nextClicks++;
  }, html);
  const fields = await connection.inspect();
  assert.equal(fields.length, 2);
  assert.ok(fields.every((field) => field.type === "custom-select" && field.path === null && field.required && !field.valid && field.value === ""));
  await connection.fill("full", true);
  await connection.job;
  assert.equal(await page.locator(".atsx-select-search__field").inputValue(), "");
  assert.equal(await page.evaluate(() => nextClicks), 0);
  assert.ok(connection.results.some((result) => result.status === "pending" && result.reason.includes("自定义选项")));
  await page.locator(".atsx-select-search__field").fill("杭州");
  const searched = await connection.inspect(true);
  assert.ok(searched.every((field) => field.value === "" && !field.valid && field.path === null));
  await connection.applyDraft(searched.at(-1).id, "北京", searched.at(-1).fieldToken);
  await connection.advance();
  await connection.fill("blank", true);
  await connection.job;
  assert.equal(await page.locator(".atsx-select-search__field").inputValue(), "杭州");
  assert.equal(await page.evaluate(() => nextClicks), 0);
  assert.equal(await page.evaluate(() => submissions), 0);
});

const intentionDefinitions = FIELD_GROUPS.find((group) => group.key === "intentions").fields;
const intentionValues = { 目标岗位: "合成开发岗位", 目标城市: "杭州", 到岗时间: "2026-12-01" };
function withIntentions(selected, values) {
  for (const [label, value] of Object.entries(values)) {
    const definition = intentionDefinitions.find((field) => field.label === label);
    assert.ok(definition, `${label} 应来自正式 S1 档案字段`);
    selected.data = writeField(selected.data, `intentions.${definition.key}`, value);
  }
  return selected;
}

test("正式S1求职意向键和标题可填写原生文本与下拉，写后逐项回读", async (t) => {
  const selected = profile();
  selected.data.intentions = {};
  withIntentions(selected, intentionValues);
  const { page, connection } = await setup(t, selected);
  const aliasLabels = { 目标岗位: "意向岗位", 目标城市: "期望城市", 到岗时间: "可入职时间" };
  const controls = Object.entries(intentionValues).map(([title, value]) => {
    const definition = intentionDefinitions.find((field) => field.label === title);
    return `<label>${definition.label}<input id="${definition.key}-text"></label><label>${aliasLabels[title]}<select id="${definition.key}-select"><option value=""></option><option value="code-${definition.key}">${value}</option></select></label>`;
  }).join("");
  await page.locator("form").evaluate((form, html) => {
    form.innerHTML = `<fieldset><legend>求职意向</legend>${html}</fieldset><button type="submit">最终提交申请</button>`;
  }, controls);
  const fields = await connection.inspect();
  assert.equal(fields.length, 6);
  for (const [label, expected] of Object.entries(intentionValues)) {
    const key = intentionDefinitions.find((field) => field.label === label).key;
    assert.equal(fields.find((field) => field.label === label).path, `intentions.${key}`);
    assert.equal(fields.find((field) => field.label === aliasLabels[label]).path, `intentions.${key}`);
    assert.equal(readValue(selected.data, `intentions.${key}`), expected);
  }
  await fill(connection);
  for (const [label, expected] of Object.entries(intentionValues)) {
    const key = intentionDefinitions.find((field) => field.label === label).key;
    assert.equal(await page.locator(`#${key}-text`).inputValue(), expected);
    assert.equal(await page.locator(`#${key}-select`).inputValue(), `code-${key}`);
    assert.equal(await page.locator(`#${key}-select option:checked`).textContent(), expected);
  }
  assert.equal(connection.results.filter((result) => result.status === "filled").length, 6);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("旧求职意向可读取，当前S1字段优先且显式清空不回填旧值", async (t) => {
  const legacy = profile();
  legacy.data.intentions = { role: "旧岗位", city: "旧城市", availableDate: "旧到岗时间" };
  const { page, connection } = await setup(t, legacy);
  const controls = Object.keys(intentionValues).map((label) => `<label>${label}<input></label>`).join("");
  const markup = `<fieldset><legend>求职意向</legend>${controls}</fieldset><button type="submit">最终提交申请</button>`;
  await page.locator("form").evaluate((form, html) => { form.innerHTML = html; }, markup);
  const values = () => page.locator("form input").evaluateAll((nodes) => nodes.map((node) => node.value));
  await fill(connection);
  assert.deepEqual(await values(), ["旧岗位", "旧城市", "旧到岗时间"]);
  const current = withIntentions(structuredClone(legacy), intentionValues);
  current.id = "current-intentions";
  await connection.switchProfile(current, [{ id: current.id, name: current.name }]);
  await fill(connection);
  assert.deepEqual(await values(), Object.values(intentionValues));
  const empty = withIntentions(structuredClone(current), { 目标岗位: "", 目标城市: " ", 到岗时间: "" });
  empty.id = "empty-intentions";
  await connection.switchProfile(empty, [{ id: empty.id, name: empty.name }]);
  await fill(connection);
  assert.deepEqual(await values(), Object.values(intentionValues));
  assert.equal(connection.results.filter((result) => result.reason.includes("换档缺值")).length, 3);
  for (const label of Object.keys(intentionValues)) {
    const key = intentionDefinitions.find((field) => field.label === label).key;
    assert.equal(readValue(empty.data, `intentions.${key}`), null);
  }
  await page.locator("form").evaluate((form, html) => { form.innerHTML = html; }, markup);
  await fill(connection, "blank");
  assert.deepEqual(await values(), ["", "", ""]);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("S1求职意向有值也不填写城市组合搜索或复合到岗日期", async (t) => {
  const { page, connection } = await setup(t, withIntentions(profile(), intentionValues));
  const controls = formilyField("city", "目标城市", '<div class="atsx-select-selection atsx-select-selection--multiple" role="combobox"><input type="text" class="atsx-select-search__field"></div>') +
    formilyField("dates", "到岗时间", '<input class="ud__native-input"><input class="ud__native-input">');
  await page.locator("form").evaluate((form, html) => {
    form.innerHTML = html + '<button id="next" type="button">下一步</button><button type="submit">最终提交申请</button>';
    window.nextClicks = 0;
    form.querySelector("#next").onclick = () => window.nextClicks++;
  }, formilyModule("求职意向", controls));
  const fields = await connection.inspect();
  assert.equal(fields.length, 4);
  assert.ok(fields.every((field) => field.path === null));
  assert.deepEqual(fields.map((field) => field.type), ["custom-select", "custom-select", "composite", "composite"]);
  await connection.fill("full", true);
  await connection.job;
  assert.deepEqual(await page.locator("form input").evaluateAll((nodes) => nodes.map((node) => node.value)), ["", "", ""]);
  assert.equal(await page.evaluate(() => nextClicks), 0);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("描述仅在已确认项目卡映射项目介绍，同名实习与无栏目不猜且保留手改", async (t) => {
  const selected = profile();
  selected.data = writeField(selected.data, "projects.0.description", "合成项目的整体介绍");
  selected.data = writeField(selected.data, "projects.0.contribution", "合成个人贡献");
  selected.data = writeField(selected.data, "projects.0.results", "合成项目成果");
  selected.data = writeField(selected.data, "experience.0.responsibilities", "不能套用为描述的实习职责");
  const { page, connection } = await setup(t, selected);
  const description = (id) => formilyField(id, "描述", '<textarea class="ud__native-input"></textarea>');
  const controls = formilyModule("项目经历", formilyCard(description("project-description") +
    formilyField("contribution", "个人贡献", "<textarea></textarea>") +
    formilyField("results", "项目成果", "<textarea></textarea>") +
    formilyCard(description("nested-description"))) + description("no-card-description")) +
    formilyModule("实习经历", formilyCard(description("intern-description"))) +
    formilyCard(description("no-section-description"));
  await page.locator("form").evaluate((form, html) => {
    form.innerHTML = html + '<button type="submit">最终提交申请</button>';
  }, controls);
  const fields = await connection.inspect();
  await fill(connection);
  assert.equal(await page.locator('[data-test="project-description"] textarea').inputValue(), "合成项目的整体介绍");
  assert.equal(fields.find((field) => field.label === "描述*" && field.section === "项目经历" && field.entryIndex === 0).path, "projects.0.description");
  assert.equal(fields.filter((field) => field.label === "描述*" && field.path !== null).length, 1);
  for (const id of ["nested-description", "no-card-description", "intern-description", "no-section-description"])
    assert.equal(await page.locator(`[data-test="${id}"] textarea`).inputValue(), "");
  assert.equal(await page.locator('[data-test="contribution"] textarea').inputValue(), "合成个人贡献");
  assert.equal(await page.locator('[data-test="results"] textarea').inputValue(), "合成项目成果");
  await page.locator('[data-test="project-description"] textarea').fill("本人手改的项目介绍");
  const next = structuredClone(selected);
  next.id = "next-project-description";
  next.data = writeField(next.data, "projects.0.description", "新档案项目介绍");
  await connection.switchProfile(next, [{ id: next.id, name: next.name }]);
  await fill(connection, "blank");
  await fill(connection);
  assert.equal(await page.locator('[data-test="project-description"] textarea').inputValue(), "本人手改的项目介绍");
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("悬浮窗的本地悠哉字体不改变网页控件，断开后卸载", async (t) => {
  const { page, connection } = await setup(t);
  const session = connection.session;
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  await page.evaluate(() => document.fonts.ready);
  const button = (await panelNodes(connection)).find((node) =>
    node.nodeName === "BUTTON" && node.children?.some((n) => n.nodeValue === "一键填写"),
  );
  const { fonts } = await session.send("CSS.getPlatformFontsForNode", { nodeId: button.nodeId });
  assert.ok(fonts.some((f) => f.isCustomFont && f.postScriptName === "Yozai-Regular"));
  assert.doesNotMatch(await page.locator("#name").evaluate((el) => getComputedStyle(el).fontFamily), /Yozai/);
  await connection.detach();
  assert.equal(await page.evaluate(() => [...document.fonts].some((f) => f.family === "SuperOfferYozai")), false);
});

test("网页面板两主按钮真实鼠标填写和补充，保留官网值与手改并停在提交前", async (t) => {
  const { context, page, connection } = await setup(t);
  const other = await context.newPage();
  await other.goto(server.url);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input id="name"></label><label>邮箱<input id="email" value="website@example.invalid"></label><label>手机<input id="phone"></label><button type="submit">最终提交申请</button>';
  });
  await page.bringToFront();
  const text = (await panelNodes(connection)).filter((node) => node.nodeType === 3).map((node) => node.nodeValue);
  assert.ok(text.includes("一键填写"));
  assert.ok(text.includes("补充填写"));
  await panelClick(page, connection, "fill");
  await until(() => connection.status === "waiting", "网页填写应结束");
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.equal(await page.locator("#phone").inputValue(), "13900000000");
  assert.equal(await page.locator("#email").inputValue(), "website@example.invalid");
  await page.locator("#name").fill("本人手改");
  await page.locator("form").evaluate((form) => form.insertAdjacentHTML("afterbegin", '<label>GitHub<input id="tail"></label>'));
  await panelClick(page, connection, "blank");
  await until(async () => (await page.locator("#tail").inputValue()) !== "" && connection.status === "waiting", "补充填写应完成空项回读");
  assert.equal(await page.locator("#tail").inputValue(), "https://example.invalid/code");
  assert.equal(await page.locator("#name").inputValue(), "本人手改");
  assert.equal(await page.locator("#email").inputValue(), "website@example.invalid");
  assert.equal(await page.evaluate(() => submissions), 0);
  assert.equal(await other.locator("#super-offer-controls").count(), 0);
  assert.equal(await page.evaluate(() => document.querySelector("#super-offer-controls").shadowRoot), null);
  assert.equal(await page.evaluate(() => typeof globalThis.__superOffer), "undefined");
  assert.ok(connection.results.some((item) => item.actual === "https://example.invalid/code" && item.status === "filled"));
});

test("悬浮球可直接启动，拖动不展开或填表，刷新后保留位置和形态", async (t) => {
  const { page, connection } = await setup(t, profile(), "", server.url, true);
  const host = page.locator("#super-offer-controls");
  assert.equal(await connection.evaluate("controlPoint", "fill"), null);
  const before = await host.boundingBox();
  assert.equal(before.width, before.height);
  assert.ok(before.width >= 40 && before.width <= 60);
  async function drag(command, dx, dy) {
    const point = await connection.evaluate("controlPoint", command);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + dx, point.y + dy, { steps: 6 });
    await page.mouse.up();
  }
  await drag("open", -300, 170);
  await until(() => connection.layout.right >= 315, "拖动结果应回传");
  assert.equal(await connection.evaluate("controlPoint", "fill"), null);
  const moved = await host.boundingBox();
  assert.ok(Math.abs(moved.x - before.x + 300) < 2 && Math.abs(moved.y - before.y - 170) < 2);
  const doc = connection.documentId;
  await page.reload();
  await until(async () => connection.documentId !== doc && (await host.count()) === 1, "授权页刷新后重新挂载");
  assert.ok(await connection.evaluate("controlPoint", "open"));
  assert.deepEqual(await host.boundingBox(), moved);
  await panelClick(page, connection, "open");
  assert.ok(await connection.evaluate("controlPoint", "fill"));
  const panel = await host.boundingBox();
  await drag("handle", -140, 60);
  const after = await host.boundingBox();
  assert.ok(Math.abs(after.x - panel.x + 140) < 2 && Math.abs(after.y - panel.y - 60) < 2);
  await page.setViewportSize({ width: 335, height: 310 });
  await until(async () => {
    const r = await host.boundingBox();
    return r.x >= 0 && r.y >= 0 && r.x + r.width <= 335 && r.y + r.height <= 310;
  }, "窗口缩小后悬浮窗应保持可见");
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("招聘页样式不覆盖悬浮球，站点模态框遮挡时保留客户端入口", async (t) => {
  const { page, connection, events } = await setup(t);
  const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
  const select = () => connection.select({
    targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles: [], startCollapsed: true,
  });
  await page.addStyleTag({content:"aside { display: none !important; right: 100vw !important; }"});
  await select();
  await panelClick(page, connection, "open");
  assert.ok(await connection.evaluate("controlPoint", "fill"));
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.textContent = "站点的必要确认";
    document.body.append(dialog);
    dialog.showModal();
  });
  events.length = 0;
  await assert.rejects(select(), /无法建立网页控制入口/);
  assert.equal(events.some(e => e.event === "ready"), false);
  assert.equal(await page.locator("#super-offer-controls").count(), 0);
  assert.equal(await page.locator("dialog[open]").count(), 1);
});

test("悬浮窗按当前文档逐项定位待处理字段，不触发提交、写入或换页", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>人工确认细节<input id="one"></label><label>其他说明内容<input id="two"></label><button type="submit">提交</button>';
  });
  await panelClick(page, connection, "fill");
  await until(() => connection.status === "waiting", "应等待人工核对");
  assert.equal(connection.state().pending, 2);
  for (const id of ["one", "two", "one"]) {
    await panelClick(page, connection, "pending");
    assert.equal(await page.evaluate(() => document.activeElement.id), id);
    assert.equal(await page.locator("#" + id).inputValue(), "");
  }
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("网页面板可鼠标收起键盘重开，矮窄视口保留操作且入口不填写或导航", async (t) => {
  const { page, connection, events } = await setup(t);
  const originalUrl = page.url();
  await panelClick(page, connection, "collapse");
  assert.equal(await connection.evaluate("controlPoint", "fill"), null);
  assert.ok(await connection.evaluate("controlPoint", "open"));
  await connection.changed();
  assert.equal(await connection.evaluate("controlPoint", "fill"), null);
  await page.keyboard.press("Enter");
  assert.ok(await connection.evaluate("controlPoint", "fill"));
  await page.keyboard.press("Escape");
  assert.equal(await connection.evaluate("controlPoint", "fill"), null);
  await panelClick(page, connection, "open");
  await page.setViewportSize({ width: 280, height: 200 });
  const bounds = await page.locator("#super-offer-controls").boundingBox();
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 280 && bounds.y + bounds.height <= 200);
  await panelClick(page, connection, "stop");
  await until(() => connection.status === "stopped", "窄视口停止按钮应可用");
  await panelClick(page, connection, "return");
  await until(() => events.some((event) => event.event === "return"), "窄视口返回按钮应可用");
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.equal(page.url(), originalUrl);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("选档时心跳保留原生选项，立刻点击填写不会使用旧档案", async (t) => {
  const { page, connection, events } = await setup(t);
  const next = profile("合成乙");
  connection.profiles.push({ id: next.id, name: next.name });
  await connection.changed();
  const options = async () => (await panelNodes(connection)).find((node) => node.nodeName === "SELECT" && node.attributes?.includes("填写档案")).children.map((node) => node.backendNodeId);
  const before = await options();
  await panelClick(page, connection, "profile");
  await connection.changed();
  assert.deepEqual(await options(), before);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await until(() => events.some((event) => event.event === "profile"), "应请求切换档案");
  const request = events.find((event) => event.event === "profile");
  assert.equal(request.profileVersionId, next.id);
  await connection.changed();
  assert.deepEqual(await options(), before);
  await panelClick(page, connection, "fill");
  await assert.rejects(connection.fill(), /切换尚未确认/);
  await page.waitForTimeout(50);
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.equal(connection.profile.id, "合成甲");
  await assert.rejects(connection.dispatch({ kind: "profile", runId: request.runId, requestId: request.requestId, profile: profile(), profiles: connection.profiles }), { code: "STALE_TASK" });
  assert.equal(connection.profileSelection.status, "pending");
  await connection.dispatch({ kind: "profile", runId: request.runId, requestId: request.requestId, profile: next, profiles: connection.profiles });
  assert.equal(await page.locator("#name").inputValue(), "");
  await panelClick(page, connection, "fill");
  await until(async () => (await page.locator("#name").inputValue()) === "合成乙", "确认后应只填写所选乙档案");
  await connection.job;
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("悬浮窗选档冲突先暂停，取消或沿用申请档案均不换档，明确选择后才通知客户端", async (t) => {
  const { page, connection, events } = await setup(t);
  const next = profile("合成乙");
  connection.profiles[0].bound = true;
  connection.profiles.push({ id: next.id, name: next.name });
  await connection.changed();
  const switches = () => events.filter((event) => event.event === "profile");
  for (const choice of ["cancel", "bound", "selected"]) {
    await panelClick(page, connection, "profile");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await until(() => connection.evaluate("controlPoint", choice), "应展示两份档案供选择");
    const text = (await panelNodes(connection)).filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(" ");
    assert.match(text, /申请档案是「合成甲」.*所选档案是「合成乙」/);
    await assert.rejects(connection.fill(), /切换尚未确认/);
    await assert.rejects(connection.control("resume"), /切换尚未确认/);
    assert.equal(switches().length, 0);
    await panelClick(page, connection, choice);
    if (choice !== "selected") await until(() => !connection.state().needsProfileConfirmation, "取消后保留原档案");
    assert.equal(connection.profile.id, "合成甲");
    assert.equal(await page.locator("#name").inputValue(), "");
  }
  await until(() => switches().length === 1, "明确选择后应只换一次档案");
  assert.equal(switches()[0].profileVersionId, next.id);
});

function advanceCommand(connection, saveDraft = false) {
  const { runId, documentId, generation, profileVersionId } = connection.state();
  return { kind: "advance", runId, documentId, generation, profileVersionId, saveDraft };
}

test("换档前的保存和下一步确认失效，即使再换回同一版本也不能复用", async (t) => {
  const { page, connection } = await setup(t);
  const saved = advanceCommand(connection, true), next = advanceCommand(connection);
  const original = connection.profile;
  await connection.switchProfile(profile("合成乙"), []);
  await assert.rejects(connection.dispatch(saved), { code: "STALE_TASK" });
  await connection.switchProfile(original, []);
  await assert.rejects(connection.dispatch(next), { code: "STALE_TASK" });
  assert.equal(page.url(), server.url + "/");
  assert.equal(await page.evaluate(() => window.saved), 0);
  await connection.dispatch(advanceCommand(connection, true));
  assert.equal(await page.evaluate(() => window.saved), 1);
});

test("客户端核对申请时刷新，悬浮窗不能补空，选回原申请后才能继续", async (t) => {
  const { page, connection, events } = await setup(t, await withTestAttachment(t));
  const before = await connection.control("review", connection.runId);
  await page.reload();
  await until(() => events.some(({ state }) => state?.documentId && state.documentId !== before.documentId),
    "刷新后应重建悬浮窗");
  assert.notEqual(connection.generation, before.generation);
  assert.equal(connection.state().needsProfileConfirmation, true);
  const buttons = (await panelNodes(connection)).filter((n) => n.nodeName === "BUTTON");
  for (const action of ["fill", "blank", "resume"])
    assert.ok(buttons.find((n) => n.attributes.includes(action))?.attributes.includes("disabled"), action);
  await assert.rejects(connection.fill("blank"), /确认/);
  await assert.rejects(connection.control("resume"), /确认/);
  await panelClick(page, connection, "blank");
  const fields = () => page.evaluate(() => [
    document.querySelector("#name").value,
    document.querySelector("#email").value,
    document.querySelector("#resume").files.length,
  ]);
  assert.deepEqual(await fields(), ["", "", 0]);

  await connection.control("cancel_review", before.runId);
  assert.equal(connection.status, "paused");
  await panelClick(page, connection, "blank");
  await until(() => !!connection.job, "选回原申请后应能主动补空");
  await connection.job;
  assert.deepEqual(await fields(), ["合成甲", "fixture@example.invalid", 1]);
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("客户端核对档案时中断待上传的简历，悬浮窗不能填写，取消后保持暂停", async (t) => {
  const { page, connection } = await setup(t, await withTestAttachment(t));
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = connection.evaluate.bind(connection);
  t.mock.method(connection, "evaluate", async (method, data) => {
    if (method === "uploadTarget") {
      entered.resolve();
      await release.promise;
    }
    return evaluate(method, data);
  });
  await connection.fill();
  await Promise.race([entered.promise, connection.job.then(() => assert.fail("未到达上传入口"))]);
  const reviewing = connection.control("review", connection.runId);
  release.resolve();
  await reviewing;
  assert.equal(connection.state().needsProfileConfirmation, true);
  const selector = async () => (await panelNodes(connection)).find((n) => n.nodeName === "SELECT" && n.attributes.includes("填写档案"));
  assert.ok((await selector()).attributes.includes("disabled"));
  await assert.rejects(connection.fill("blank"), /确认/);
  await panelClick(page, connection, "resume");
  await connection.control("cancel_review", connection.runId);
  await connection.job;
  assert.equal(connection.status, "paused");
  assert.equal(connection.state().needsProfileConfirmation, false);
  assert.ok(!(await selector()).attributes.includes("disabled"));
  assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 0);
  await connection.control("resume");
  await connection.job;
  assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 1);
});

test("申请改绑使旧任务暂停，确认后也不能用旧版本指令启动填写", async (t) => {
  const { page, connection } = await setup(t);
  const next = profile("合成乙"), runId = connection.runId;
  const profiles = [...connection.profiles, { id: next.id, name: next.name, bound: true }];
  await connection.dispatch({ kind: "binding", runId, profiles });
  assert.equal(connection.status, "paused");
  await assert.rejects(connection.fill("blank"), /改绑/);
  await assert.rejects(connection.control("resume"), /改绑/);
  await assert.rejects(connection.dispatch({
    kind: "profile", runId, profile: next, profiles: profiles.map((p) => ({ ...p, bound: !p.bound })),
  }), { code: "STALE_TASK" });
  assert.equal(connection.state().needsProfileConfirmation, true);
  assert.equal(connection.profiles.find((p) => p.bound).id, next.id);
  await connection.dispatch({ kind: "profile", runId, profile: next, profiles });
  assert.equal(connection.state().needsProfileConfirmation, false);
  await assert.rejects(connection.dispatch({ kind: "fill", runId, profileVersionId: "合成甲", mode: "full" }), { code: "STALE_TASK" });
  assert.equal(await page.locator("#name").inputValue(), "");
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成乙");
});

test("换档失败可在网页重选，停止后的确认不自动填写，过期run不操作当前页", async (t) => {
  const { page, connection, events } = await setup(t);
  const next = profile("合成乙");
  connection.profiles.push({ id: next.id, name: next.name });
  await connection.changed();
  const first = await chooseLastProfile(page, connection, events);
  await connection.dispatch({ kind: "profile_failed", runId: first.runId, requestId: first.requestId, message: "档案读取失败" });
  const text = (await panelNodes(connection)).filter((node) => node.nodeType === 3).map((node) => node.nodeValue).join(" ");
  assert.match(text, /档案读取失败.*重新选择或返回客户端/);
  assert.equal(connection.profile.id, "合成甲");
  const second = await chooseLastProfile(page, connection, events, 2);
  await panelClick(page, connection, "stop");
  await until(() => connection.status === "stopped", "应立即停止");
  for (const command of [
    { kind: "control", action: "pause" },
    { kind: "disconnect" },
    { kind: "profile", requestId: second.requestId, profile: next, profiles: connection.profiles },
  ]) await assert.rejects(connection.dispatch({ ...command, runId: "unrelated-run" }), { code: "STALE_TASK" });
  assert.equal(connection.status, "stopped");
  await connection.dispatch({ kind: "profile", runId: second.runId, requestId: second.requestId, profile: next, profiles: connection.profiles });
  assert.equal(connection.status, "stopped");
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.equal(await page.evaluate(() => submissions), 0);
});

test("换档途中刷新后拒绝迟到确认，不把旧请求绑定到新文档", async (t) => {
  const { page, connection, events } = await setup(t);
  const next = profile("合成乙");
  connection.profiles.push({ id: next.id, name: next.name });
  await connection.changed();
  const request = await chooseLastProfile(page, connection, events);
  const previousDocument = connection.documentId;
  await page.reload();
  await until(() => connection.context && connection.documentId !== previousDocument, "刷新应重建隔离面板");
  assert.equal(connection.state().needsProfileConfirmation, false);
  await assert.rejects(connection.dispatch({ kind: "profile", runId: request.runId, requestId: request.requestId, profile: next, profiles: connection.profiles }), { code: "STALE_TASK" });
  await assert.rejects(connection.dispatch({ kind: "profile_failed", runId: request.runId, requestId: request.requestId, message: "迟到失败" }), { code: "STALE_TASK" });
  assert.equal(connection.profile.id, "合成甲");
  assert.equal(await page.locator("#name").inputValue(), "");
});

test("选定页面板成功后只切前台一次，心跳不抢焦点且未授权标签无面板", async (t) => {
  const { context, page, connection, events } = await setup(t);
  const other = await context.newPage();
  await other.goto(server.url);
  await other.bringToFront();
  const original = page.bringToFront.bind(page);
  let foreground = 0;
  t.mock.method(page, "bringToFront", async () => { foreground++; await original(); });
  const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
  events.length = 0;
  await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles: [{ id: "合成甲", name: "合成甲" }], autoAdvance: false });
  assert.equal(foreground, 1);
  assert.equal(await page.evaluate(() => document.hasFocus()), true);
  assert.equal(events.filter((event) => event.event === "ready").length, 1);
  await other.bringToFront();
  await connection.changed();
  await connection.control("pause");
  assert.equal(foreground, 1);
  assert.equal(await other.evaluate(() => document.hasFocus()), true);
  assert.equal(await other.locator("#super-offer-controls").count(), 0);
});

test("绑定时页面离开已确认流程不发ready或切前台", async (t) => {
  const { page, connection, events } = await setup(t);
  const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
  const mount = connection.mount.bind(connection);
  let moved = false, foreground = 0;
  t.mock.method(connection, "mount", async () => {
    if (!moved) { moved = true; await page.goto(server.url + "/unconfirmed-flow"); }
    return mount();
  });
  t.mock.method(page, "bringToFront", async () => { foreground++; });
  events.length = 0;
  await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles: [] });
  assert.equal(connection.status, "paused");
  assert.equal(connection.context, null);
  assert.equal(events.some((event) => event.event === "ready"), false);
  assert.equal(foreground, 0);
  assert.equal(await page.locator("#super-offer-controls").count(), 0);
});

test("面板心跳只发送必要视图，不含完整档案、附件路径或历史填写内容", async (t) => {
  const { connection, events } = await setup(t);
  connection.profile.attachment = { name: "synthetic.pdf", path: "/private-synthetic-file", bytes: 1, sha256: "" };
  connection.profiles[0].data = { private: "profile-must-stay-in-host" };
  connection.record({ fieldId: "historical", label: "旧项", status: "pending", actual: "historical-private-value", reason: "待处理" });
  const evaluate = connection.evaluate.bind(connection);
  let view;
  t.mock.method(connection, "evaluate", (method, value) => {
    if (method === "update") view = value;
    return evaluate(method, value);
  });
  await connection.changed();
  assert.deepEqual(Object.keys(view).sort(), ["connected", "filled", "generation", "kept", "message", "needsProfileConfirmation", "pending",
    "pendingIds", "profileName", "profileSelection", "profileVersionId", "profiles", "status", "total"].sort());
  assert.deepEqual(view.pendingIds, []);
  assert.equal(view.kept, 0);
  assert.equal(view.total, 1);
  assert.deepEqual(view.profiles, [{ id: "合成甲", name: "合成甲" }]);
  assert.equal(view.pending, 1);
  assert.equal(view.filled, 0);
  const payload = JSON.stringify(view);
  assert.ok(!payload.includes("private") && !payload.includes("historical") && !payload.includes("synthetic.pdf"));
  assert.equal(events.filter((event) => event.event === "state").at(-1).state.results[0].actual, "historical-private-value");
});

test("普通HTTP非安全上下文仍能从网页选档并确认后填写", async (t) => {
  const { context, page, connection, events } = await setup(t);
  await context.route("http://synthetic-form.example.invalid/**", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><label>姓名<input id="name"></label><button type="submit">最终提交</button>',
  }));
  await page.goto("http://synthetic-form.example.invalid/application");
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.equal(await page.evaluate(() => typeof crypto.randomUUID), "undefined");
  const next = profile("合成乙"), profiles = [{ id: "合成甲", name: "合成甲" }, { id: next.id, name: next.name }];
  const target = (await connection.listTargets()).find((item) => connection.targets.get(item.id) === page);
  await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles, autoAdvance: false });
  const request = await chooseLastProfile(page, connection, events);
  assert.ok(request.requestId.startsWith(connection.documentId + ":"));
  await connection.dispatch({ kind: "profile", runId: request.runId, requestId: request.requestId, profile: next, profiles });
  await panelClick(page, connection, "fill");
  await until(async () => (await page.locator("#name").inputValue()) === "合成乙", "HTTP网页应能使用确认后的档案");
  await connection.job;
});

test("受控快手SPA的页面列表、填写状态和结果保留岗位号而隐藏片段秘密", async (t) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const connection = new BrowserConnection();
  t.after(async () => {
    await connection.detach();
    await context.close();
  });
  // 所有请求在本机回放，不访问真实招聘站，也不使用用户浏览器。
  await context.route("**/*", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><meta charset="utf-8"><title>受控快手岗位</title><form onsubmit="window.submissions++;return false"><label>姓名<input id="name"></label><button type="submit">最终提交申请</button></form><script>window.submissions=0</script>',
  }));
  const expected = "https://zhaopin.kuaishou.cn/recruit/e/#/official/trainee/job-info/33086";
  await page.goto(expected + "?token=private-token&account=private-account");
  connection.attach(browser);
  const targets = await connection.listTargets();
  const target = targets.find((x) => connection.targets.get(x.id) === page);
  assert.equal(target.url, expected);
  const selected = profile();
  await connection.select({
    targetId: target.id,
    runId: crypto.randomUUID(),
    profile: selected,
    profiles: [{ id: selected.id, name: selected.name }],
    autoAdvance: false,
  });
  await fill(connection, "blank");
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.equal(connection.state().url, expected);
  assert.ok(connection.state().results.some((x) => x.status === "filled"));
  assert.ok(connection.state().results.every((x) => x.url === expected));
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("只读检查区分密码框、嵌入页面和零字段，提示可消除且不写入网页", async (t) => {
  const { page, connection } = await setup(t);
  const check = () => connection.dispatch({ kind: "inspect" });
  const notices = () => connection.state().results.filter((x) => x.fieldId === "page-inspection");
  connection.record({ fieldId: "kept", label: "既有结果", status: "filled", actual: "合成值", reason: "已回读" });
  await page.locator("form").evaluate((form) => {
    form.innerHTML = "<p>公开岗位介绍</p>";
    window.inputEvents = 0;
    document.addEventListener("input", () => window.inputEvents++);
    document.addEventListener("change", () => window.inputEvents++);
  });
  assert.deepEqual(await connection.inspect(), []);
  assert.equal(notices().length, 0);
  assert.deepEqual(await check(), []);
  assert.equal(connection.state().status, "ready");
  assert.match(notices()[0].reason, /未识别出表单字段/);
  assert.match(notices()[0].reason, /不能仅据此判断需要登录/);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>密码<input id="password" type="password" value="synthetic-password"></label>';
  });
  assert.deepEqual(await check(), []);
  assert.equal(notices().length, 1);
  assert.match(notices()[0].reason, /检测到可见密码输入框/);
  assert.equal(await page.locator("#password").inputValue(), "synthetic-password");
  assert.ok(!notices()[0].reason.includes("synthetic-password"));
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<input type="password" style="display:none"><iframe id="visible-frame" srcdoc="<input id=embedded value=untouched>"></iframe><iframe hidden srcdoc="<input>"></iframe>';
  });
  assert.equal(await page.locator('input[type="password"]').isVisible(), false);
  assert.equal(await page.frameLocator("#visible-frame").locator("#embedded").inputValue(), "untouched");
  assert.deepEqual(await check(), []);
  assert.match(notices()[0].reason, /1 个可见嵌入页面/);
  assert.ok(!notices()[0].reason.includes("可见密码"));
  assert.equal(await page.frameLocator("#visible-frame").locator("#embedded").inputValue(), "untouched");
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input id="name" value="原有合成值"></label>';
  });
  const fields = await check();
  assert.ok(Array.isArray(fields));
  assert.equal(fields[0].path, "basic.name");
  assert.equal(notices().length, 0);
  assert.equal(connection.state().results.find((x) => x.fieldId === "kept").actual, "合成值");
  assert.equal(await page.locator("#name").inputValue(), "原有合成值");
  assert.equal(await page.evaluate(() => window.inputEvents), 0);
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("停止后晚到的只读检查不覆盖当前任务提示", async (t) => {
  const { connection } = await setup(t);
  const original = connection.evaluate.bind(connection);
  let resume, observed;
  const gate = new Promise((resolve) => { resume = resolve; });
  const entered = new Promise((resolve) => { observed = resolve; });
  t.mock.method(connection, "evaluate", async (method, data) => {
    const result = await original(method, data);
    if (method === "inspect") {
      observed();
      await gate;
    }
    return result;
  });
  const pending = connection.dispatch({ kind: "inspect" });
  await entered;
  await connection.control("stop");
  resume();
  await assert.rejects(pending, (error) => error.code === "STALE_TASK");
  assert.equal(connection.state().status, "stopped");
  assert.ok(connection.state().results.every((x) => x.fieldId !== "page-inspection"));
});

test("空页全填和补空保留待办且不点下一步，迟到表单可显式重试", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<p>申请页正在加载</p><button type="button" id="empty-next">下一步</button>';
    window.nextClicks = 0;
    document.querySelector("#empty-next").onclick = () => window.nextClicks++;
  });
  for (const mode of ["full", "blank"]) {
    await connection.dispatch({ kind: "inspect" });
    await connection.fill(mode, true);
    await connection.job;
    assert.equal(connection.status, "waiting");
    assert.match(connection.message, /再次点击填写／补空/);
    assert.ok(connection.state().results.some((x) => x.fieldId === "page-inspection" && x.status === "pending"));
    assert.equal(await page.evaluate(() => window.nextClicks), 0);
    assert.equal(await page.evaluate(() => document.readyState), "complete");
  }
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<label>姓名<input id="name"></label><label>邮箱<input id="email"></label><button type="submit">最终提交申请</button>';
  });
  await fill(connection, "blank");
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.equal(await page.locator("#email").inputValue(), "fixture@example.invalid");
  assert.ok(connection.state().results.every((x) => x.fieldId !== "page-inspection"));
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("无字段经历区和折叠资料仍能展开新增后填写", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<section id="education"><h2>教育经历</h2><button id="add" type="button">新增教育经历</button></section>';
    document.querySelector("#add").onclick = () => document.querySelector("#add").insertAdjacentHTML("beforebegin", '<fieldset><legend>教育经历</legend><label>学校<input name="school"></label></fieldset>');
  });
  assert.equal((await connection.inspect()).length, 0);
  await fill(connection);
  assert.deepEqual(await page.locator('[name="school"]').evaluateAll((els) => els.map((el) => el.value)), ["样本大学", "样本研究院"]);
  await page.locator("form").evaluate((form) => form.insertAdjacentHTML("afterbegin", '<details><summary>基本资料</summary><label>姓名<input id="name"></label></details>'));
  await fill(connection);
  assert.equal(await page.locator("details").evaluate((el) => el.open), true);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.ok(connection.state().results.every((x) => x.fieldId !== "page-inspection"));
});

const smsLogin = '<h2>手机号码登录</h2><input type="text" placeholder="手机号码" id="login-phone"><input type="text" placeholder="验证码" id="login-code"><button type="button" id="get-code">获取验证码</button><button type="button" id="login-submit">登录</button><label><input type="checkbox" id="consent">同意并阅读 用户协议 与 求职者个人信息保护指引</label><button type="button" id="login-next">下一步</button>';

test("验证码登录表单检查、全填、补空及浮框继续都等待本人", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form, html) => {
    form.innerHTML = html;
    window.loginActions = 0;
    for (const button of form.querySelectorAll("button")) button.onclick = () => window.loginActions++;
  }, smsLogin);
  assert.deepEqual(await connection.dispatch({ kind: "inspect" }), []);
  assert.match(connection.state().results.find((x) => x.fieldId === "page-inspection").reason, /验证码登录/);
  assert.equal(connection.status, "paused");
  assert.match(connection.message, /本人处理登录/);
  for (const mode of ["full", "blank"]) {
    await connection.fill(mode, true);
    await connection.job;
    assert.equal(connection.status, "paused");
    assert.match(connection.message, /本人处理登录/);
    assert.equal(await page.locator("#login-phone").inputValue(), "");
    assert.equal(await page.locator("#login-code").inputValue(), "");
    assert.equal(await page.locator("#consent").isChecked(), false);
  }
  const generation = connection.generation;
  const point = await connection.evaluate("controlPoint", "resume");
  await page.mouse.click(point.x, point.y);
  for (let i = 0; i < 50 && generation === connection.generation; i++) await page.waitForTimeout(20);
  assert.notEqual(connection.generation, generation);
  for (let i = 0; i < 50 && connection.status === "running"; i++) await page.waitForTimeout(20);
  assert.equal(connection.status, "paused");
  assert.equal(await page.locator("#login-phone").inputValue(), "");
  assert.equal(await page.evaluate(() => window.loginActions), 0);
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("普通申请里的手机或验证码加顶栏登录不误判登录表单", async (t) => {
  const { page, connection } = await setup(t);
  for (const withCode of [false, true]) {
    await page.locator("form").evaluate((form, code) => {
      document.querySelector("header")?.remove();
      form.insertAdjacentHTML("beforebegin", '<header><button type="button">登录</button></header>');
      form.innerHTML = '<label>手机号码<input id="phone"></label><label>姓名<input id="name"></label>' + (code ? '<label>验证码<input id="captcha"></label>' : '');
    }, withCode);
    assert.equal((await connection.evaluate("inspect")).needsLogin, false);
    await fill(connection, "blank");
    assert.equal(await page.locator("#phone").inputValue(), "13900000000");
    assert.equal(await page.locator("#name").inputValue(), "合成甲");
    if (withCode) assert.equal(await page.locator("#captcha").inputValue(), "");
  }
});

test("明确登录路由的扫码视图不会自动下一步", async (t) => {
  const { page, connection } = await setup(t);
  await page.goto(server.url + "/campus/login");
  await page.locator("form").evaluate((form) => {
    form.innerHTML = '<h1>扫码登录</h1><p>请使用手机扫描二维码</p><button type="button" id="qr-next">下一步</button>';
    window.nextClicks = 0;
    document.querySelector("#qr-next").onclick = () => window.nextClicks++;
  });
  const targets = await connection.listTargets();
  const target = targets.find((x) => connection.targets.get(x.id) === page);
  await connection.select({ targetId: target.id, runId: crypto.randomUUID(), profile: profile(), profiles: [], autoAdvance: true });
  assert.deepEqual(await connection.dispatch({ kind: "inspect" }), []);
  await fill(connection);
  assert.equal(connection.status, "paused");
  assert.match(connection.message, /明确的登录页面/);
  assert.equal(await page.evaluate(() => window.nextClicks), 0);
});

test("检查后才出现的登录表单拦截旧字段草稿、下一步和附件", async (t) => {
  const { page, connection } = await setup(t);
  const fields = await connection.inspect(true);
  const phone = fields.find((x) => x.path === "basic.name");
  const file = fields.find((x) => x.type === "file");
  await page.locator("form").evaluate((form, html) => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.innerHTML = html;
    form.before(dialog);
    window.loginActions = 0;
    for (const button of dialog.querySelectorAll("button")) button.onclick = () => window.loginActions++;
  }, smsLogin);
  await connection.applyDraft(phone.id, "不能写入的合成草稿", phone.fieldToken);
  assert.equal(connection.status, "paused");
  assert.equal(await page.locator("#name").inputValue(), "");
  await connection.advance(false);
  assert.equal(connection.status, "paused");
  await connection.advance(true);
  assert.equal(connection.status, "paused");
  connection.profile.attachment = { name: "fixture.pdf", path: "must-not-be-read", bytes: 0, sha256: "" };
  await assert.rejects(connection.replaceAttachment(file.id, true, file.fieldToken), { code: "STALE_TASK" });
  assert.equal(connection.status, "paused");
  assert.equal(await page.locator("#resume").evaluate((el) => el.files.length), 0);
  assert.equal(await page.evaluate(() => window.loginActions), 0);
  assert.equal(await page.evaluate(() => window.saved), 0);
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("停止后晚到的空页填写不恢复待办或触发下一步", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) => { form.innerHTML = '<p>加载中</p><button type="button">下一步</button>'; });
  const original = connection.evaluate.bind(connection);
  let resume, observed;
  const gate = new Promise((resolve) => { resume = resolve; });
  const entered = new Promise((resolve) => { observed = resolve; });
  t.mock.method(connection, "evaluate", async (method, data) => {
    const result = await original(method, data);
    if (method === "inspect") { observed(); await gate; }
    return result;
  });
  await connection.fill("blank", true);
  await entered;
  await connection.control("stop");
  resume();
  await connection.job;
  assert.equal(connection.status, "stopped");
  assert.match(connection.message, /已停止/);
  assert.ok(connection.state().results.every((x) => x.fieldId !== "page-inspection"));
});

test("填写中才出现的短信登录仍拦截当前字段和后续操作", async (t) => {
  const { page, connection } = await setup(t);
  const original = connection.evaluate.bind(connection);
  let appeared = false;
  t.mock.method(connection, "evaluate", async (method, data) => {
    if (method === "write" && !appeared) {
      appeared = true;
      await page.locator("form").evaluate((form, html) => {
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        dialog.innerHTML = html;
        form.before(dialog);
      }, smsLogin);
    }
    return original(method, data);
  });
  await connection.fill("full", true);
  await connection.job;
  assert.equal(appeared, true);
  assert.equal(connection.status, "paused");
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.equal(await page.locator("#login-phone").inputValue(), "");
  assert.equal(await page.locator("#login-code").inputValue(), "");
  assert.equal(await page.locator("#consent").isChecked(), false);
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("字段语义不明确时不猜；正向取值只读取允许路径", () => {
  const [x] = inferMappings([
    { label: "开始时间", section: "", autocomplete: "" },
  ]);
  assert.equal(x.path, null);
  assert.equal(readValue(profile().data, "basic.name"), "合成甲");
  assert.equal(readValue(profile().data, "__proto__.x"), null);
});
test("空白表单写后回读、日期缺日不猜、局部失败仍处理长页尾部", async (t) => {
  const { page, connection } = await setup(t);
  const state = await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.equal(await page.locator("#gender").inputValue(), "f");
  assert.equal(
    await page.locator("#tail").inputValue(),
    "https://example.invalid/code",
  );
  assert.equal(await page.locator("#birth").inputValue(), "");
  assert.ok(state.results.some((x) => x.reason.includes("日期缺少")));
  assert.ok(state.results.some((x) => x.reason.includes("不可写")));
  assert.equal(await page.evaluate(() => window.submissions), 0);
});
test("补空不覆盖网站原有非空内容", async (t) => {
  const { page, connection } = await setup(t);
  await page.evaluate(
    () => (document.querySelector("#email").value = "existing@example.invalid"),
  );
  await fill(connection, "blank");
  assert.equal(
    await page.locator("#email").inputValue(),
    "existing@example.invalid",
  );
});
test("✱必填标记不影响明确字段识别，未知项、补空和手改保护仍保留", async (t) => {
  const { page, connection } = await setup(t);
  await page.evaluate(() => {
    document.querySelector("#name").parentElement.firstChild.textContent =
      "Full name✱";
    document.querySelector("#email").parentElement.firstChild.textContent =
      "Email ✱";
    document
      .querySelector("form")
      .insertAdjacentHTML(
        "afterbegin",
        '<label>Unfamiliar question✱<input id="unknown-required"></label>',
      );
  });
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.equal(
    await page.locator("#email").inputValue(),
    "fixture@example.invalid",
  );
  assert.equal(await page.locator("#unknown-required").inputValue(), "");
  assert.equal(
    (await connection.inspect()).find(
      (field) => field.label === "Unfamiliar question✱",
    ).path,
    null,
  );
  await page.locator("#name").fill("本人手改");
  const next = profile("合成乙");
  next.data.basic.email = "next@example.invalid";
  await connection.switchProfile(next, [{ id: next.id, name: next.name }]);
  await fill(connection, "blank");
  assert.equal(await page.locator("#name").inputValue(), "本人手改");
  assert.equal(
    await page.locator("#email").inputValue(),
    "fixture@example.invalid",
  );
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "本人手改");
  assert.equal(
    await page.locator("#email").inputValue(),
    "next@example.invalid",
  );
  assert.equal(await page.evaluate(() => window.submissions), 0);
});
test("重复执行不会重复新增教育经历", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  await fill(connection);
  assert.equal(await page.locator("[name=school]").count(), 2);
  assert.deepEqual(
    await page
      .locator("[name=school]")
      .evaluateAll((xs) => xs.map((x) => x.value)),
    ["样本大学", "样本研究院"],
  );
});
test("手改后即使改回工具原值仍保留归属保护", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  await page.locator("#name").fill("用户改动");
  await page.locator("#name").fill("合成甲");
  await connection.switchProfile(profile("合成乙"), [
    { id: "合成乙", name: "合成乙" },
  ]);
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("手动修改")),
  );
});
test("换档更新工具值，缺值和减少经历保留旧内容并标红", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  const next = profile("合成乙");
  delete next.data.basic.github;
  next.data.education = next.data.education.slice(0, 1);
  await connection.switchProfile(next, [{ id: next.id, name: next.name }]);
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成乙");
  assert.equal(
    await page.locator("#tail").inputValue(),
    "https://example.invalid/code",
  );
  assert.equal(
    await page.locator("[name=school]").nth(1).inputValue(),
    "样本研究院",
  );
  assert.ok(
    await page.locator("#tail").getAttribute("data-super-offer-pending"),
  );
});
test("页面拒绝写入时不能假报成功", async (t) => {
  const { page, connection } = await setup(t);
  await page.evaluate(() =>
    document
      .querySelector("#name")
      .addEventListener("input", (e) => (e.target.value = "")),
  );
  const result = await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "");
  assert.equal(
    result.results.find((x) => x.label === "姓名")?.status,
    "pending",
  );
  assert.equal(
    await page.locator("#tail").inputValue(),
    "https://example.invalid/code",
  );
});
test("停止使旧代次写入失效，手动已填值保留", async (t) => {
  const { page, connection } = await setup(t);
  await connection.fill();
  const old = connection.packet({
    fieldId: (await connection.inspect()).find((x) => x.label === "GitHub").id,
    value: "late",
    mode: "full",
  });
  await connection.control("stop");
  await connection.job;
  const before = await page.locator("#tail").inputValue();
  assert.equal((await connection.evaluate("write", old)).status, "stale");
  assert.equal(await page.locator("#tail").inputValue(), before);
});
test("刷新后仅旧值相同不足以恢复覆盖权", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  await page.reload();
  await page.waitForTimeout(250);
  await page.evaluate(() => (document.querySelector("#name").value = "合成甲"));
  await connection.switchProfile(profile("合成乙"), [
    { id: "合成乙", name: "合成乙" },
  ]);
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("来源无法确认")),
  );
});
test("目标页绑定，不随活动标签页转移；主世界无宿主桥接", async (t) => {
  const { context, page, connection } = await setup(t);
  const other = await context.newPage();
  await other.goto(server.url + "/other");
  await other.bringToFront();
  await fill(connection);
  assert.equal(await other.locator("#name").inputValue(), "");
  assert.equal(
    await page.evaluate(() => typeof globalThis.__superOfferSend),
    "undefined",
  );
  assert.equal(
    await page.evaluate(() => typeof globalThis.__superOffer),
    "undefined",
  );
});
test("主世界原型改写不取得隔离世界权限或破坏回读", async (t) => {
  const { page, connection } = await setup(t);
  await page.evaluate(() => {
    Array.prototype.toJSON = function () {
      return ["hostile"];
    };
  });
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "合成甲");
  assert.ok(
    connection
      .state()
      .results.some((x) => x.label === "姓名" && x.status === "filled"),
  );
});
test("真实鼠标浮框控制可暂停和返回；主世界伪造事件不触发", async (t) => {
  const { page, connection, events } = await setup(t);
  const point = await connection.evaluate("controlPoint", "return");
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(100);
  assert.ok(events.some((e) => e.event === "return"));
  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent("super-offer", { detail: { command: "fill" } }),
    ),
  );
  await page.waitForTimeout(50);
  assert.equal(await page.locator("#name").inputValue(), "");
});
async function withTestAttachment(t, content = "synthetic") {
  const dir = await mkdtemp(path.join(tmpdir(), "so-browser-"));
  t.after(async () => {
    assert.ok(
      path
        .resolve(dir)
        .startsWith(path.resolve(tmpdir()) + path.sep + "so-browser-"),
    );
    await rm(dir, { recursive: true, force: true });
  });
  const bytes = Buffer.from(`%PDF-1.7\n${content}`);
  const file = path.join(dir, "fixture.pdf");
  await writeFile(file, bytes);
  const p = profile();
  p.attachment = {
    name: "fixture.pdf",
    path: file,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  return p;
}
async function confirmAttachment(connection, fieldId) {
  const field = (await connection.inspect(true)).find((f) => f.id === fieldId);
  return connection.dispatch({ kind: "upload", runId: connection.runId, fieldId, fieldToken: field.fieldToken, confirmed: true });
}
test("已有附件需确认，上传失败不阻塞其它字段，成功需页面状态", async (t) => {
  const { page, connection } = await setup(t, await withTestAttachment(t));
  await page.evaluate(() => {
    document
      .querySelector("#resume")
      .setAttribute("data-existing-file", "old.pdf");
    window.failUpload = true;
  });
  await fill(connection);
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("确认替换")),
  );
  const upload = (await connection.inspect()).find((x) => x.type === "file");
  await confirmAttachment(connection, upload.id);
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("上传失败")),
  );
  assert.equal(
    await page.locator("#tail").inputValue(),
    "https://example.invalid/code",
  );
  await page.evaluate(() => (window.failUpload = false));
  await confirmAttachment(connection, upload.id);
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("上传完成状态")),
  );
});
for (const mode of ["full", "blank"]) {
  test(`配套附件只送到明确的简历入口，其他上传口保持空白 ${mode}`, async (t) => {
    const { page, connection } = await setup(t, await withTestAttachment(t));
    await page.locator("fieldset").filter({ has: page.locator("#resume") }).evaluate((area) => {
      area.innerHTML = `<legend>材料</legend>
        <div><label>作品集<input type="file" accept=".pdf"></label></div>
        <div><label>学历证书<input type="file" accept=".pdf"></label></div>
        <div><label>上传附件<input type="file" accept=".pdf"></label></div>
        <div><label>简历照片<input type="file" accept=".pdf"></label></div>
        <div><label>Upload your CV<input type="file" accept=".pdf"></label><output></output></div>`;
      window.attachmentChanges = [];
      area.addEventListener("change", (event) => {
        const input = event.target;
        window.attachmentChanges.push(input.labels[0].textContent);
        const feedback = input.parentElement.parentElement.querySelector("output");
        if (feedback) feedback.textContent = "Upload complete";
      });
    });
    await fill(connection, mode);
    assert.deepEqual(await page.evaluate(() => window.attachmentChanges), ["Upload your CV"]);
    const files = page.locator("input[type=file]");
    assert.deepEqual(await files.evaluateAll((inputs) => inputs.map((el) => el.files.length)), [0, 0, 0, 0, 1]);
    assert.equal(await files.last().evaluate((el) => el.files[0].text()), "%PDF-1.7\nsynthetic");
    const fields = (await connection.inspect()).filter((field) => field.type === "file");
    const result = (field) => connection.state().results.find((row) => row.fieldId === field.id);
    assert.deepEqual(fields.map((f) => result(f).status), ["pending", "pending", "pending", "pending", "filled"]);
    for (const field of fields.slice(0, 4)) {
      await confirmAttachment(connection, field.id);
      assert.match(result(field).reason, /简历入口|简历上传入口/);
      assert.equal(result(field).label, field.label);
    }
    assert.deepEqual(await page.evaluate(() => window.attachmentChanges), ["Upload your CV"]);
    assert.equal(await page.locator("#tail").inputValue(), "https://example.invalid/code");
    assert.equal(await page.evaluate(() => window.submissions), 0);
  });
  test(`列表附件核对同一行的旧链接、回执和替换确认 ${mode}`, async t => {
    const { page, connection } = await setup(t, await withTestAttachment(t));
    await page.locator("form").evaluate(form => {
      const row = (id, before = "", area = "upload") => `<ul><li class="text">简历</li><li class="input">
        ${before}<div class="${area}"><input id="${id}" type="file"></div><output></output></li></ul>`;
      form.innerHTML = row("link", '<a href="/download/1">已上传简历</a>') +
        row("receipt", '<span>已上传</span><button type="button">删除</button>', "form-group") +
        row("prior", "<output>已上传：原简历.pdf</output><span>上次上传失败</span>") +
        row("empty") + row("separate", '<input type="file" id="other" style="display:none"><output for="other"></output>');
      window.received = [];
      form.addEventListener("change", e => {
        window.received.push(e.target.id);
        e.target.closest("li").querySelector("output").textContent = "上传成功";
      });
    });
    const { results } = await fill(connection, mode);
    const [link, receipt, prior, empty, separate] = await connection.inspect(true);
    const result = field => results.find(r => r.fieldId === field.id);
    assert.deepEqual(await page.evaluate(() => window.received), ["empty", "separate"]);
    for (const f of [link, receipt, prior]) assert.match(result(f).reason, /确认替换/);
    assert.equal(result(empty).status, "filled");
    assert.equal(result(separate).status, "verify");
    await page.locator("form a").evaluate(a => a.href = "/changed.pdf");
    await assert.rejects(connection.replaceAttachment(link.id, true, link.fieldToken), { code: "STALE_TASK" });
    await confirmAttachment(connection, link.id);
    assert.deepEqual(await page.evaluate(() => window.received), ["empty", "separate", "link"]);
    assert.equal(await page.locator("#link").evaluate(el => el.files[0].text()), "%PDF-1.7\nsynthetic");
  });
  test(`同排隐藏文件框不影响当前简历的替换确认 ${mode}`, async t => {
    const { page, connection } = await setup(t, await withTestAttachment(t));
    await page.locator("form").evaluate(form => {
      const hidden = id => `<input type="file" id="${id}" style="display:none">`;
      const row = (id, before, status, area = "upload") => `<ul><li class="text">简历</li><li class="input">
        ${before}<div class="${area}">${status}<input id="${id}" type="file"></div><output for="${id}"></output></li></ul>`;
      form.innerHTML = row("old", hidden("other"), "<div>已上传</div>") +
        row("saved", hidden("second"), '<div><output for="second">已上传</output><p>上传完成</p></div>', "form-group") +
        row("shared", "", hidden("third") + "<div>已上传</div>") +
        row("empty", hidden("fourth"), '<output for="fourth">已上传</output>请检查<b>已上传</b>的文件');
      window.received = [];
      form.addEventListener("change", e => {
        window.received.push(e.target.id);
        form.querySelector(`output[for="${e.target.id}"]`).textContent = "上传成功";
      });
    });
    const { results } = await fill(connection, mode);
    const [old, saved, shared, empty] = await connection.inspect(true);
    const result = field => results.find(r => r.fieldId === field.id);
    assert.deepEqual(await page.evaluate(() => window.received), ["empty"]);
    for (const f of [old, saved, shared]) assert.match(result(f).reason, /确认替换/);
    assert.equal(result(empty).status, "filled");
    await page.locator(".upload > div").first().evaluate(node => node.textContent = "已上传：另一份.pdf");
    await assert.rejects(connection.replaceAttachment(old.id, true, old.fieldToken), { code: "STALE_TASK" });
    await confirmAttachment(connection, old.id);
    assert.deepEqual(await page.evaluate(() => window.received), ["empty", "old"]);
    assert.equal(await page.locator("#old").evaluate(el => el.files[0].text()), "%PDF-1.7\nsynthetic");
    assert.equal(await page.evaluate(() => window.submissions), 0);
  });
  test(`附件用途核对跨容器关联的上传按钮，不借用其他入口的提示 ${mode}`, async t => {
    const { page, connection } = await setup(t, await withTestAttachment(t));
    await page.locator("form").evaluate(form => {
      form.innerHTML = `<input type="file" id="doc" aria-label="简历">
        <button type="button" aria-controls="doc">上传推荐人简历</button>
        <div class="upload"><input type="file" id="cv" aria-label="简历"></div>
        <button type="button" aria-controls="note cv" aria-describedby="note">上传</button>
        <span hidden id="note">授权书</span>
        <input type="file" id="icon" aria-label="简历">
        <button type="button" aria-controls="icon"><img alt="上传推荐人简历"></button>
        <input type="file" id="pdf" aria-label="简历">
        <label for="pick"><img alt="上传推荐人简历"></label>
        <div class="upload"><input type="file" id="doc2" aria-label="简历">
          <button type="button" id="pick" aria-controls="pdf">上传</button></div>
        <button type="button" aria-controls="doc2">上传本人简历</button>`;
      const pick = form.querySelector("#pick");
      if ("ariaControlsElements" in pick) pick.ariaControlsElements = [form.querySelector("#pdf")];
      window.received = [];
      form.addEventListener("change", e => window.received.push(e.target.id));
    });
    await fill(connection, mode);
    const fields = await connection.inspect(true);
    assert.deepEqual(await page.evaluate(() => window.received), ["doc2"]);
    assert.deepEqual(fields.map(f => f.resumeUpload), [false, false, false, false, true]);
    for (const f of fields.slice(0, -1)) await confirmAttachment(connection, f.id);
    const own = (await connection.inspect(true)).at(-1);
    await page.locator("#pick").evaluate(button => button.setAttribute("aria-controls", "doc2"));
    await assert.rejects(connection.replaceAttachment(own.id, true, own.fieldToken), { code: "STALE_TASK" });
    assert.equal((await connection.inspect()).at(-1).resumeUpload, false);
    assert.deepEqual(await page.locator("form input").evaluateAll(nodes => nodes.map(el => el.files.length)), [0, 0, 0, 0, 1]);
    assert.deepEqual(await page.evaluate(() => window.received), ["doc2"]);
    assert.equal(await page.evaluate(() => window.submissions), 0);
  });
}
test("列表附件核对行标题，确认替换也不能将本人简历交给其他人或材料入口", async t => {
  const { page, connection } = await setup(t, await withTestAttachment(t));
  await page.locator("form").evaluate(form => {
    form.innerHTML = ["推荐人简历", "授权书", "学历证书", "附件", "文件", "本人简历"].map(title =>
      '<ul><li class="text">' + title + '</li><li class="input"><input type="file" aria-label="简历">' +
      (title === "附件" ? "<span>请上传作品集</span>" : '<button type="button">上传 PDF 文件</button>') + "</li></ul>").join("") +
      '<span hidden id="purpose">上传本人简历</span>';
    form.querySelector("ul:nth-child(5) button").setAttribute("aria-description", "上传授权书");
    form.querySelector("ul:last-of-type button").setAttribute("aria-describedby", "purpose");
    window.received = [];
    form.addEventListener("change", e => window.received.push(e.target.closest("ul").firstChild.textContent));
  });
  await fill(connection);
  const fields = await connection.inspect(true);
  assert.deepEqual(fields.map(f => f.resumeUpload), [false, false, false, false, false, true]);
  await page.locator("#purpose").evaluate(note => note.textContent = "上传推荐人简历");
  const old = fields.at(-1);
  await assert.rejects(connection.replaceAttachment(old.id, true, old.fieldToken), { code: "STALE_TASK" });
  for (const f of fields.slice(0, -1)) await confirmAttachment(connection, f.id);
  assert.deepEqual(await page.evaluate(() => window.received), ["本人简历"]);
  assert.deepEqual(await page.locator("form input").evaluateAll(nodes => nodes.map(el => el.files.length)), [0, 0, 0, 0, 0, 1]);
});
test("配套附件不会借用旁边证书的成功回执", async (t) => {
  const { page, connection } = await setup(t, await withTestAttachment(t));
  await page.locator("fieldset").filter({ has: page.locator("#resume") }).evaluate((area) => {
    area.innerHTML = `<legend>材料</legend><div><label>证书<input type="file" accept="image/png"></label><output></output></div>
      <div><label>简历附件<input id="resume" type="file"></label><output></output></div>`;
    area.querySelector("#resume").addEventListener("change", () => {
      const [certificateStatus, resumeHelp] = area.querySelectorAll("output");
      certificateStatus.textContent = "上传成功";
      resumeHelp.textContent = "请等待，上传成功后才可继续";
    });
  });
  await fill(connection);
  const resume = (await connection.inspect()).find((f) => f.label === "简历附件");
  const record = connection.state().results.find((r) => r.fieldId === resume.id);
  assert.equal(record.status, "verify");
  assert.equal(record.actual, "fixture.pdf");
});
test("配套附件在已有简历链接时先确认，原有成功字样不能充当新回执", async (t) => {
  const { page, connection } = await setup(t, await withTestAttachment(t, "profile A"));
  await page.locator("fieldset").filter({ has: page.locator("#resume") }).evaluate((area) => {
    area.innerHTML = `<legend>附件</legend><label>简历附件<input id="resume" type="file"></label>
      <a href="/previous-file.pdf">旧简历.pdf</a><output></output>`;
    window.attachmentChanges = 0;
    area.addEventListener("change", () => { window.attachmentChanges++; });
  });
  const resume = (await connection.inspect()).find((f) => f.label === "简历附件");
  const record = () => connection.state().results.find((r) => r.fieldId === resume.id);
  await fill(connection, "blank");
  assert.equal(await page.evaluate(() => window.attachmentChanges), 0);
  assert.match(record().reason, /确认替换/);
  await page.locator("a").evaluate((link) => { link.href = "/materials/123"; link.textContent = "查看简历"; });
  const next = await withTestAttachment(t, "profile B");
  next.id = "合成乙";
  await connection.switchProfile(next, [{ id: next.id, name: next.name }]);
  await fill(connection, "full");
  assert.equal(await page.evaluate(() => window.attachmentChanges), 0);
  await page.locator("output").evaluate((el) => { el.textContent = "上传成功"; });
  await confirmAttachment(connection, resume.id);
  assert.equal(await page.locator("#resume").evaluate((el) => el.files[0].text()), "%PDF-1.7\nprofile B");
  assert.equal(await page.evaluate(() => window.attachmentChanges), 1);
  assert.equal(record().status, "verify");
  assert.equal(record().actual, "fixture.pdf");
});
test("配套附件回执在停止后到达时不会更新结果", async (t) => {
  const { connection } = await setup(t, await withTestAttachment(t));
  const original = connection.evaluate.bind(connection);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  t.mock.method(connection, "evaluate", async (method, data) => {
    const result = await original(method, data);
    if (method === "uploaded") { entered.resolve(); await release.promise; }
    return result;
  });
  const resume = (await connection.inspect()).find((f) => f.type === "file");
  await connection.fill("full");
  await entered.promise;
  await connection.control("stop");
  release.resolve();
  await connection.job;
  assert.equal(connection.status, "stopped");
  assert.ok(!connection.state().results.some((r) => r.fieldId === resume.id));
});
test("明确下一步可访问第二页，最终提交仍不会触发", async (t) => {
  const { page, connection } = await setup(t);
  await fill(connection);
  connection.results = [];
  await connection.advance(false);
  await page.waitForURL("**/step2");
  await page.waitForTimeout(200);
  await fill(connection);
  assert.equal(
    await page.locator("#tail").inputValue(),
    "https://example.invalid/code",
  );
  await connection.advance(false);
  assert.equal(await page.evaluate(() => window.submissions), 0);
});
test("必要字段阻塞下一步，保存草稿仅在明确操作时发生", async (t) => {
  const { page, connection } = await setup(t);
  await connection.advance(false);
  assert.ok(page.url().endsWith("/"));
  assert.match(connection.message, /必填/);
  await page.locator("#name").fill("人工补齐");
  await connection.advance(true);
  assert.equal(await page.evaluate(() => window.saved), 1);
  assert.equal(await page.evaluate(() => window.submissions), 0);
});
test("换到其它站点必须重新选择，不能继续写入", async (t) => {
  const { page, connection } = await setup(t);
  const otherOrigin = server.url.replace("127.0.0.1", "localhost");
  await page.goto(otherOrigin);
  await page.waitForTimeout(150);
  assert.equal(connection.context, null);
  assert.match(connection.message, /离开授权站点/);
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "");
});
test("经历缺少某个控件时其它条目的对应关系不移位", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("#add").click();
  await page
    .locator("[name=major]")
    .first()
    .evaluate((el) => el.parentElement.remove());
  await fill(connection);
  assert.equal(await page.locator("[name=major]").inputValue(), "软件工程");
});
test("单选枚举写后回读，用户改选后保持手改优先", async (t) => {
  const { page, connection } = await setup(t);
  await page
    .locator("#gender")
    .evaluate(
      (el) =>
        (el.parentElement.outerHTML =
          '<fieldset><legend>性别</legend><label>男<input type="radio" name="gender" value="m"></label><label>女<input type="radio" name="gender" value="f"></label></fieldset>'),
    );
  await fill(connection);
  assert.equal(await page.locator("[name=gender]:checked").inputValue(), "f");
  await page.locator("[name=gender][value=m]").check();
  await fill(connection);
  assert.equal(await page.locator("[name=gender]:checked").inputValue(), "m");
});
test("复选框按勾选状态回读，未勾选列待处理并保留手改", async (t) => {
  const { page, connection } = await setup(t);
  await page.locator("form").evaluate((form) =>
    form.insertAdjacentHTML(
      "afterbegin",
      '<fieldset><legend>行业选项</legend>' +
        '<label>未选行业<input id="unchecked-industry" type="checkbox" value="IT/Tech"></label>' +
        '<label>已选行业<input id="checked-industry" type="checkbox" value="Education" checked></label>' +
        '<label>未设置提交值的选项<input id="empty-checkbox" type="checkbox" value="" checked></label>' +
        "</fieldset>",
    ),
  );
  assert.equal(await page.locator("#unchecked-industry").isChecked(), false);
  assert.equal(await page.locator("#checked-industry").isChecked(), true);
  const fields = (await connection.inspect()).filter(
    (field) => field.type === "checkbox",
  );
  assert.deepEqual(fields.map((field) => field.path), [null, null, null]);
  assert.deepEqual(fields.map((field) => field.value), [
    "",
    "Education",
    "未设置提交值的选项",
  ]);
  const results = () =>
    connection.state().results
      .filter((result) => fields.some((field) => field.id === result.fieldId))
      .map(({ status, actual }) => ({ status, actual }));
  await fill(connection, "blank");
  assert.deepEqual(results(), [
    { status: "pending", actual: "" },
    { status: "preserved", actual: "Education" },
    { status: "preserved", actual: "未设置提交值的选项" },
  ]);
  assert.equal(await page.locator("#unchecked-industry").isChecked(), false);
  assert.equal(await page.locator("#checked-industry").isChecked(), true);
  await page.locator("#unchecked-industry").check();
  await page.locator("#checked-industry").uncheck();
  for (const mode of ["full", "blank"]) {
    await fill(connection, mode);
    assert.equal(await page.locator("#unchecked-industry").isChecked(), true);
    assert.equal(await page.locator("#checked-industry").isChecked(), false);
    assert.deepEqual(results(), [
      { status: "preserved", actual: "IT/Tech" },
      { status: "pending", actual: "" },
      { status: "preserved", actual: "未设置提交值的选项" },
    ]);
  }
  assert.equal(await page.evaluate(() => window.submissions), 0);
});

test("自动跨步骤只因真正的必填校验等待，最终提交不执行", async (t) => {
  const { page, connection } = await setup(t);
  await connection.fill("full", true);
  await page.waitForURL("**/step2");
  await page.waitForFunction(
    () =>
      document.querySelector("#tail")?.value === "https://example.invalid/code",
  );
  assert.equal(await page.evaluate(() => window.submissions), 0);
  assert.ok(
    connection.state().results.some((x) => x.reason.includes("日期缺少")),
  );
});
test("同站点同标签页跳到其它申请也需重新确认流程", async (t) => {
  const { page, connection } = await setup(t);
  await page.goto(server.url + "/different-application");
  await page.waitForTimeout(150);
  assert.equal(connection.context, null);
  assert.match(connection.message, /申请流程/);
  await fill(connection);
  assert.equal(await page.locator("#name").inputValue(), "");
});
