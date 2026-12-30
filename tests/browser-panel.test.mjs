import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { emptyProfile } from "../src/types.ts";

const previousFailure = "等待浏览器连接超时。请将浏览器置于前台，核对连接提示后重试。";
const currentFailure = "本次浏览器附着失败，请核对后重试。";
const unrelatedFailure = "合成的页面列表错误，仍需处理。";
const connectedMessage = "已连接现有浏览器，请选择本次申请页面。";
const evidenceDir = process.env.SUPER_OFFER_TEST_EVIDENCE_DIR;
let server, browser, origin;
before(async () => {
  server = await createServer({
    configFile: false, envFile: false, publicDir: false, plugins: [react()],
    cacheDir: resolve(".s0-work/browser-panel-vite-cache"),
    optimizeDeps: { entries: ["index.html"] },
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error",
  });
  await server.listen();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const executablePath = process.env.SUPER_OFFER_TEST_BROWSER;
  if (executablePath) browser = await chromium.launch({ executablePath, headless: true });
  else {
    const errors = [];
    for (const channel of ["msedge", "chrome"]) {
      try { browser = await chromium.launch({ channel, headless: true }); break; }
      catch (error) { errors.push(`${channel}: ${error.message.split("\n")[0]}`); }
    }
    if (!browser) throw Error("需安装 Edge/Chrome 或设置 SUPER_OFFER_TEST_BROWSER：\n" + errors.join("\n"));
  }
  console.info(`受控界面浏览器：${browser.version()}；真实 React 界面，本机 IPC 替身`);
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
});
after(async () => { await browser?.close(); await server?.close(); });

async function openHome(t, { applications = false, reducedMotion = "no-preference", timezoneId } = {}) {
  const data = emptyProfile();
  data.basic.name = "合成档案姓名";
  const workspace = { activity: { browser: false, source: false, interview: false },
    state: { contractVersion: 1, schemaVersion: 2, datasetId: "synthetic-dataset", revision: 0,
      profiles: [{ id: "profile-a", name: "合成档案", currentVersionId: "version-a", versions: [{ id: "version-a", profileId: "profile-a", createdAt: "2026-11-21T00:00:00Z", data }] }],
      jobs: [], applications: [], events: [], interviews: [], assets: [], providers: [], tasks: [] },
    providerStatus: [], dataDirectory: "合成隔离工作区" };
  workspace.state.profiles[0].versions.push({ id: "version-b", profileId: "profile-a", createdAt: "2026-11-21T01:00:00Z", data: structuredClone(data) });
  workspace.state.profiles[0].versions[1].data.basic.name = "合成第二版";
  if (applications) {
    for (const suffix of ["a", "b"]) {
      const name = suffix.toUpperCase();
      workspace.state.jobs.push({ id: `job-${suffix}`, createdAt: "2026-11-21T00:00:00Z", data: {
        company: `合成公司${name}`, title: `合成岗位${name}`, channel: "合成校招", batch: "2026", jobCode: name, url: "", jd: "合成岗位说明",
      } });
      workspace.state.applications.push({ id: `application-${suffix}`, jobSnapshotId: `job-${suffix}`, profileVersionId: `version-${suffix}`,
        stage: "pending", endReason: null, confirmedSubmittedAt: null, createdAt: "2026-11-21T00:00:00Z", updatedAt: "2026-11-21T00:00:00Z",
        revision: 1, nextAction: "", dueAt: null, notes: "" });
    }
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion, timezoneId });
  let externalRequests = 0;
  const errors = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    externalRequests++;
    return route.abort();
  });
  await context.addInitScript(({ workspace, unrelatedFailure, connectedMessage, applications }) => {
    const fixture = window.__browserPanelFixture = {
      statusCalls: 0, connectionCalls: 0, pending: null, mutations: [], applications: workspace.state.applications,
      commands: [], history: [],
      activate(applicationId, profileVersionId, id = "run-a") {
        Object.assign(this.state, { runId: id, profileVersionId, generation: this.state.generation + "-next",
          targetId: "synthetic-target", documentId: "page", needsProfileConfirmation: false });
        this.run = { id, applicationId, profileVersionId, state: this.state };
      },
      state: { connected: false, targetId: null, documentId: null, generation: "initial", runId: null,
        status: "disconnected", message: "连接已关闭，已有进度保留", url: "", profileVersionId: null,
        profileName: "", results: [], pending: 0 },
      finish(error) {
        const current = this.pending;
        if (!current) throw Error("没有待响应的合成连接");
        this.pending = null;
        if (error) current.reject({ code: "BROWSER_CONNECT_FAILED", message: error });
        else {
          this.state = { ...this.state, connected: true, status: "ready", message: connectedMessage, generation: `connected-${this.connectionCalls}` };
          current.resolve([{ id: "synthetic-target", title: "合成申请页", url: "https://example.invalid/apply" }]);
        }
      },
    };
    if (applications) {
      fixture.state.connected = true;
      fixture.activate("application-a", "version-a");
    }
    let listener = 0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback() { return ++listener; },
      async invoke(command, args) {
        if (command.startsWith("plugin:event|")) return ++listener;
        if (command !== "request") throw Error(`未定义 IPC ${command}`);
        const request = args.request;
        if (request.kind === "snapshot") return structuredClone(workspace);
        if (request.kind === "mutate") {
          const mutation = request.mutation;
          fixture.mutations.push(mutation);
          const application = workspace.state.applications.find((item) => item.id === mutation.id);
          if (!application) throw Error("合成申请不存在");
          if (mutation.kind === "update_application") application.profileVersionId = mutation.profileVersionId;
          else if (mutation.kind === "confirm_submitted") { application.stage = "applied"; application.confirmedSubmittedAt = mutation.submittedAt; }
          else throw Error(`未定义合成mutation ${mutation.kind}`);
          application.revision++;
          return { id: application.id };
        }
        if (request.kind === "source" && request.command.kind === "list")
          return { versions: [], limits: { files: 100, fileBytes: 1000, totalBytes: 10000, encoding: "合成范围" } };
        if (request.kind === "interview" && request.command.kind === "list") return [];
        if (request.kind === "browser") {
          if (request.command.kind === "status") {
            fixture.statusCalls++;
            return structuredClone({ state: fixture.state, run: fixture.run || null, history: fixture.history });
          }
          if (request.command.kind === "connect") {
            fixture.connectionCalls++;
            return new Promise((resolve, reject) => { fixture.pending = { resolve, reject }; });
          }
          if (request.command.kind === "disconnect") {
            fixture.state.connected = false;
            fixture.state.runId = fixture.state.profileVersionId = fixture.run = null;
            fixture.state.status = "disconnected";
            return fixture.state;
          }
          if (request.command.kind === "select") {
            fixture.selection = structuredClone(request.command);
            fixture.activate(request.command.applicationId, request.command.profileVersionId, fixture.history.length ? "run-b" : "run-a");
            fixture.run.selection = request.command.selection;
            fixture.history.unshift(structuredClone(fixture.run));
            return fixture.state;
          }
          if (request.command.kind === "resume_run") {
            const saved = fixture.history.find((h) => h.id === request.command.runId);
            fixture.activate(saved.applicationId, saved.profileVersionId, saved.id);
            return fixture.state;
          }
          if (request.command.kind === "control" && ["review", "cancel_review"].includes(request.command.action)) {
            fixture.state.needsProfileConfirmation = request.command.action === "review";
            fixture.state.status = "paused";
            fixture.state.generation += "-paused";
            return structuredClone(fixture.state);
          }
          if (["switch_profile", "draft", "fill", "advance"].includes(request.command.kind)) {
            fixture.commands.push(request.command);
            if (request.command.kind === "switch_profile") {
              fixture.activate(fixture.run.applicationId, request.command.profileVersionId);
              fixture.run.selection = request.command.selection;
            }
            if (request.command.kind === "draft") return { id: "draft" };
            return fixture.state;
          }
          if (fixture.fields && request.command.kind === "inspect") return structuredClone(fixture.fields);
          if (fixture.fields && request.command.kind === "upload") {
            const field = fixture.fields.find((item) => item.id === request.command.fieldId);
            if (!field || field.fieldToken !== request.command.fieldToken)
              throw { code: "STALE_TASK", message: "页面或配套简历已变化，请重新核对。" };
            fixture.uploads.push(request.command);
            return fixture.state;
          }
          if (fixture.fields && request.command.kind === "write_answer") {
            const field = fixture.fields.find((item) => item.id === request.command.fieldId);
            if (!field || field.fieldToken !== request.command.fieldToken)
              throw { code: "STALE_TASK", message: "所选问题或页面已变化，请重新核对字段。" };
            fixture.writes.push({ ...request.command, question: field.label });
            field.value = request.command.value;
            field.fieldToken += "-written";
            return fixture.state;
          }
          if (["targets", "inspect"].includes(request.command.kind))
            throw { code: "FIXTURE_BUSINESS_ERROR", message: unrelatedFailure };
        }
        throw Error(`未定义合成请求 ${request.kind}/${request.command?.kind}`);
      },
    };
  }, { workspace, unrelatedFailure, connectedMessage, applications });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await context.close();
    assert.equal(externalRequests, 0);
    assert.deepEqual(errors, []);
  });
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 45000 });
  return page;
}
async function setup(t, options) {
  const page = await openHome(t, { ...options, reducedMotion: "reduce" });
  await page.getByRole("navigation").getByRole("button", { name: "浏览器填写", exact: true }).click();
  const panel = page.getByRole("region", { name: "浏览器与投递", exact: true });
  await panel.getByText("连接已关闭，已有进度保留", { exact: true }).waitFor();
  return { page, panel };
}
async function startConnect(page) {
  await page.getByRole("button", { name: "连接现有浏览器", exact: true }).click();
  await page.getByRole("button", { name: "正在等待浏览器连接…", exact: true }).waitFor();
  await page.waitForFunction(() => !!window.__browserPanelFixture.pending);
}
async function finishConnect(page, error = null) {
  await page.evaluate((message) => window.__browserPanelFixture.finish(message), error);
  await page.waitForFunction(label => [...document.querySelectorAll("button")].some(button =>
    button.textContent.trim() === label && !button.disabled), error ? "连接现有浏览器" : "刷新页面列表");
}
async function capture(page, name) {
  if (!evidenceDir) return;
  const rendered = await page.evaluate(() => ({
    visibleText: document.body.innerText,
    connectionCalls: window.__browserPanelFixture.connectionCalls,
    statusCalls: window.__browserPanelFixture.statusCalls,
    connected: window.__browserPanelFixture.state.connected,
    mutations: window.__browserPanelFixture.mutations,
    applications: window.__browserPanelFixture.applications,
  }));
  const sourceHashes = {};
  for (const file of ["src/BrowserPanel.tsx", "src/App.tsx", "tests/browser-panel.test.mjs"])
    sourceHashes[file] = createHash("sha256").update(await readFile(file)).digest("hex");
  await page.screenshot({ path: resolve(evidenceDir, `${name}.png`), fullPage: true });
  await writeFile(resolve(evidenceDir, `${name}.json`), JSON.stringify({ browser: browser.version(), mode: "正式React界面＋受控IPC替身，非真实浏览器授权验收", sourceHashes, ...rendered }, null, 2));
}

async function checkLanding(page, resize = false) {
  const progress = await page.waitForFunction(() => {
    const time = document.querySelector(".arrival-card")?.getAnimations()[0]?.currentTime;
    return time >= 250 && time;
  }, null, { timeout: 4000 });
  if (resize) await page.setViewportSize({ width: 900, height: 620 });
  const [actual, target] = await page.evaluate(async before => {
    await new Promise(requestAnimationFrame);
    const card = document.querySelector(".arrival-card");
    const [motion] = card.getAnimations();
    if (motion.currentTime < before) throw Error(`收拢进度倒退：${before} → ${motion.currentTime} ms`);
    await motion.finished;
    return [card, document.querySelector(".postal-art")].map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { cx: x + width / 2, cy: y + height / 2, width, height };
    });
  }, progress);
  for (const key of Object.keys(target))
    assert.ok(Math.abs(actual[key] - target[key]) < 1, `${key} 实际 ${actual[key]}，预期 ${target[key]}`);
}

test("喜报落在当前申请的邮票上，播放后可切换双色侧栏且不会重播", async t => {
  const page = await openHome(t, { applications: true, timezoneId: "Asia/Shanghai" });
  const intro = page.getByRole("dialog", { name: /喜报到了/ });
  await intro.getByRole("button", { name: "按任意键跳过" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".arrival video")?.currentTime > 0);
  assert.equal(await page.locator(".brand").evaluate(button => {
    button.focus();
    return document.activeElement === button;
  }), false);
  assert.match(await page.locator(".postal-ink").textContent(), /2026\.11\.21/);
  await checkLanding(page);
  await intro.waitFor({ state: "detached", timeout: 1800 });
  assert.ok(await page.locator(".brand img").evaluate(el => el.naturalWidth > 0));
  const rail = page.getByRole("navigation", { name: "主导航" });
  assert.equal(await rail.locator("button svg").count(), 9);
  const current = rail.locator('[aria-current="page"] svg');
  const colors = svg => svg.evaluate(el => [getComputedStyle(el).fill, getComputedStyle(el).color]);
  const selected = await colors(current);
  const browserTab = rail.getByRole("button", { name: "浏览器填写" });
  const idle = await colors(browserTab.locator("svg"));
  assert.equal(new Set([...selected, ...idle]).size, 4);
  await browserTab.click();
  assert.equal(await browserTab.getAttribute("aria-current"), "page");
  assert.deepEqual(await colors(browserTab.locator("svg")), selected);
  await page.getByTitle("Super-Offer 首页").click();
  await page.locator(".postal").waitFor();
  assert.equal(await intro.count(), 0);
});

test("收拢中缩窗仍对准邮票，洛杉矶按当地日期盖戳", async t => {
  const page = await openHome(t, { applications: true, timezoneId: "America/Los_Angeles" });
  await checkLanding(page, true);
  assert.match(await page.locator(".postal-ink").textContent(), /2026\.11\.20/);
});

for (const [modifier, key] of [["Control", "ArrowDown"], ["Shift", "Slash"]]) {
  test(`${modifier}+${key} 跳过后先松开修饰键，长按不操作看板，松开重按才生效`, async t => {
    const page = await openHome(t, { applications: true });
    const title = page.locator(".letter-intro h1");
    assert.equal(await title.textContent(), "合成岗位B");
    await page.keyboard.down(modifier);
    await page.keyboard.down(key);
    await page.keyboard.up(modifier);
    await page.keyboard.down(key); // 同一物理键未松开，产生 repeat。
    await page.keyboard.up(key);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await title.textContent(), "合成岗位B");
    assert.equal(await page.locator("dialog[open],input:focus").count(), 0);
    await page.keyboard.press(key);
    if (key === "ArrowDown") await title.filter({ hasText: "合成岗位A" }).waitFor();
    else await page.locator(".searchfield input:focus").waitFor();
  });
}

for (const key of ["CapsLock", "x"]) {
  test(`${key} 跳过后没有收到松键事件，仍可切换岗位、搜索和输入`, async t => {
    const page = await openHome(t, { applications: true });
    const title = page.locator(".letter-intro h1");
    assert.equal(await title.textContent(), "合成岗位B");
    await page.keyboard.down(key);
    await page.locator(".arrival").waitFor({ state: "detached", timeout: 800 });
    await page.keyboard.press("ArrowDown");
    await title.filter({ hasText: "合成岗位A" }).waitFor({ timeout: 1500 });
    const search = page.locator(".searchfield input");
    await page.keyboard.press("Slash");
    await page.locator(".searchfield input:focus").waitFor({ timeout: 1500 });
    await page.keyboard.press("Tab");
    assert.equal(await search.evaluate(el => el === document.activeElement), false);
    await search.click();
    await page.keyboard.type("abc");
    assert.equal(await search.inputValue(), "abc");
  });
}

test("失焦恢复后拦截跳过键的重复事件，漏收松键也允许重新按下", async t => {
  const page = await openHome(t, { applications: true });
  const title = page.locator(".letter-intro h1");
  assert.equal(await title.textContent(), "合成岗位B");
  const key = { key: "ArrowDown", code: "ArrowDown" };
  await page.locator(".arrival").dispatchEvent("keydown", key);
  await page.locator(".arrival").waitFor({ state: "detached", timeout: 800 });
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.locator(".brand").dispatchEvent("keydown", { ...key, repeat: true });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await title.textContent(), "合成岗位B");
  await page.keyboard.press("ArrowDown");
  await title.filter({ hasText: "合成岗位A" }).waitFor({ timeout: 1500 });
});

test("左 Shift 跳过后漏收松键，仍可用右 Shift 输入大写字母", async t => {
  const page = await openHome(t, { applications: true });
  await page.locator(".arrival").dispatchEvent("keydown", { key: "Shift", code: "ShiftLeft", shiftKey: true });
  await page.locator(".arrival").waitFor({ state: "detached", timeout: 800 });
  const search = page.locator(".searchfield input");
  await search.click();
  await page.keyboard.press("ShiftRight+KeyA");
  assert.equal(await search.inputValue(), "A");
});

test("任意键立即跳过，不触发底层快捷键，下一次按键恢复正常", async t => {
  const page = await openHome(t, { applications: true });
  for (const key of ["Space", "Enter", "Escape", "Tab", "a", "ArrowDown", "/", "Control+k"]) {
    if (key !== "Space") await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".postal-art").waitFor();
    const intro = page.getByRole("dialog", { name: /喜报到了/ });
    await intro.waitFor();
    const initial = await page.locator(".letter-intro h1").textContent();
    await page.keyboard.press(key);
    await intro.waitFor({ state: "detached", timeout: 800 });
    await page.getByRole("navigation").waitFor();
    assert.equal(await page.locator("dialog[open],input:focus").count(), 0, key);
    assert.equal(await page.locator(".letter-intro h1").textContent(), initial, key);
  }
  await page.keyboard.press("/");
  await page.locator(".searchfield input:focus").waitFor();
});

test("减少动态效果、界面热更新和视频加载失败都不会阻塞看板", async t => {
  const page = await openHome(t, { reducedMotion: "reduce" });
  const rail = page.getByRole("navigation");
  await rail.waitFor({ timeout: 1600 });
  await page.locator(".arrival").waitFor({ state: "detached", timeout: 1600 });
  const mediaCount = () => page.evaluate(() =>
    performance.getEntriesByType("resource").filter(entry => entry.name.endsWith(".mp4")).length);
  assert.equal(await mediaCount(), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(origin + "/?activation=fixture", { waitUntil: "domcontentloaded" });
  await rail.waitFor({ timeout: 1600 });
  assert.equal(await page.locator(".arrival").count(), 0);
  assert.equal(await mediaCount(), 0);
  let failed = false;
  await page.route("**/*.mp4", route => { failed = true; return route.abort(); });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await rail.waitFor({ timeout: 1600 });
  await page.locator(".arrival").waitFor({ state: "detached", timeout: 1600 });
  assert.equal(failed, true);
  assert.equal(await page.locator(".arrival").count(), 0);
});

test("Linux 插件不可用时不加载视频，视频读取失败也能直接操作看板", async t => {
  const page = await openHome(t, { reducedMotion: "reduce" });
  await page.addInitScript(() => { window.__SUPER_OFFER_WEBM__ = location.search === "?ready"; });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const requests = [];
  await page.route(/\.(mp4|webm)$/, route => {
    requests.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  for (const query of ["", "?ready"]) {
    await page.goto(origin + "/" + query, { waitUntil: "domcontentloaded" });
    const profiles = page.getByRole("navigation").getByRole("button", { name: "个人档案" });
    await profiles.click({ timeout: 1600 });
    assert.equal(await profiles.getAttribute("aria-current"), "page");
    assert.deepEqual(requests, query ? ["/assets/arrival.webm"] : []);
  }
});

test("连接重试不保留旧超时或关闭提示，成功会话和临时编辑保持", async (t) => {
  const { page, panel } = await setup(t);
  await panel.getByText("仅本次填写的临时值（不修改档案）", { exact: true }).click();
  await panel.getByLabel("基本信息 · 姓名", { exact: true }).fill("合成临时姓名");
  await startConnect(page);
  await finishConnect(page, previousFailure);
  await page.getByRole("alert").filter({ hasText: previousFailure }).waitFor();
  await startConnect(page);
  const polls = await page.evaluate(() => window.__browserPanelFixture.statusCalls);
  await page.waitForFunction((count) => window.__browserPanelFixture.statusCalls > count, polls);
  await capture(page, "retry-pending");
  assert.equal(await page.getByText(previousFailure, { exact: true }).count(), 0);
  assert.equal(await panel.getByText("连接已关闭，已有进度保留", { exact: true }).count(), 0);
  assert.equal(await panel.getByRole("status").getByText("正在等待浏览器连接…", { exact: true }).count(), 1);
  await finishConnect(page);
  await panel.getByText(connectedMessage, { exact: true }).waitFor();
  assert.equal(await panel.getByRole("group", {name:"本次申请页面"}).getByRole("button",{name:/合成申请页/}).count(), 1);
  assert.equal(await panel.getByLabel("基本信息 · 姓名", { exact: true }).inputValue(), "合成临时姓名");
  assert.equal(await panel.getByLabel("填写档案", { exact: true }).inputValue(), "version-a");
  assert.equal(await page.getByText(previousFailure, { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.__browserPanelFixture.connectionCalls), 2);
  await capture(page, "retry-success");
});

test("打开助手前明确选页，沿用所选档案、悬浮球模式和新建申请的默认值", async t => {
  const {page,panel}=await setup(t);
  await startConnect(page);
  await finishConnect(page);
  const launch=panel.getByRole("button",{name:"在此页面打开悬浮球",exact:true});
  await panel.getByRole("button",{name:"悬浮球",exact:true}).click();
  assert.equal(await launch.isDisabled(),true);
  await panel.getByRole("button",{name:/合成申请页/}).click();
  await panel.getByLabel("填写档案",{exact:true}).selectOption("version-b");
  await panel.getByRole("button",{name:"新建申请记录"}).click();
  const dialog=page.getByRole("dialog",{name:"新增申请"});
  assert.equal(await dialog.getByLabel("当前阶段").inputValue(),"pending");
  assert.equal(await dialog.getByLabel("关联档案版本").inputValue(),"version-b");
  assert.equal(await dialog.getByLabel("来源链接").inputValue(),"https://example.invalid/apply");
  await dialog.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(await page.evaluate(()=>!!window.__browserPanelFixture.selection),false);
  await launch.click();
  await page.waitForFunction(()=>!!window.__browserPanelFixture.selection);
  const command=await page.evaluate(()=>window.__browserPanelFixture.selection);
  assert.equal(command.targetId,"synthetic-target");
  assert.equal(command.profileVersionId,"version-b");
  assert.equal(command.startCollapsed,true);
  assert.equal(command.applicationId,null);
  await panel.getByRole("button",{name:"悬浮窗",exact:true}).click();
  await panel.getByRole("button",{name:"在此页面打开悬浮窗",exact:true}).click();
  await page.waitForFunction(()=>window.__browserPanelFixture.selection.startCollapsed === false);
});

async function setupLinkedPage(t) {
  const { page, panel } = await setup(t, { applications: true });
  await panel.getByRole("button", { name: "断开连接" }).click();
  await startConnect(page);
  await finishConnect(page);
  await panel.getByRole("button", { name: /合成申请页/ }).click();
  return {
    page, panel, profile: panel.getByLabel("填写档案"), application: panel.getByLabel("关联申请（可选）"),
    launch: panel.getByRole("button", { name: "在此页面打开悬浮窗" }),
    selection: () => page.evaluate(() => window.__browserPanelFixture.selection),
  };
}

test("关联申请默认使用固定版本，切换申请不沿用上一版临时值", async (t) => {
  const { panel, profile, application, launch, selection } = await setupLinkedPage(t);
  await panel.getByText("仅本次填写的临时值（不修改档案）").click();
  await panel.getByLabel("基本信息 · 姓名", { exact: true }).fill("旧临时值");
  await application.selectOption("application-b");
  assert.equal(await profile.inputValue(), "version-b");
  await application.selectOption("application-a");
  assert.equal(await profile.inputValue(), "version-a");
  await application.selectOption("application-b");
  await launch.click();
  const command = await selection();
  assert.equal(command.applicationId, "application-b");
  assert.equal(command.profileVersionId, "version-b");
  assert.equal(command.selection.basic.name, "合成第二版");
});

test("手选档案与申请冲突时可取消或指定版本，临时值只随手选版本生效", async (t) => {
  const { page, panel, profile, application, launch, selection } = await setupLinkedPage(t);
  await profile.selectOption("version-b");
  await application.selectOption("application-a");
  assert.equal(await profile.inputValue(), "version-b");
  await panel.getByText("仅本次填写的临时值（不修改档案）").click();
  await panel.getByLabel("基本信息 · 姓名", { exact: true }).fill("第二版临时值");
  await launch.click();
  assert.equal(await selection(), undefined);
  const dialog = page.getByRole("dialog", { name: "选择本次填写档案" });
  assert.match(await dialog.innerText(), /合成档案 · V1.*合成档案 · V2/s);
  await dialog.getByRole("button", { name: "取消" }).click();
  assert.equal(await selection(), undefined);
  await launch.click();
  await dialog.getByRole("button", { name: "使用所选档案" }).click();
  const manual = await selection();
  assert.equal(manual.applicationId, "application-a");
  assert.equal(manual.profileVersionId, "version-b");
  assert.equal(manual.expectedBinding, "version-a");
  assert.equal(manual.selection.basic.name, "第二版临时值");
  await launch.click();
  await dialog.getByRole("button", { name: "使用申请档案" }).click();
  const command = await selection();
  assert.equal(command.applicationId, "application-a");
  assert.equal(command.profileVersionId, "version-a");
  assert.equal(command.selection.basic.name, "合成档案姓名");
  assert.equal(await profile.inputValue(), "version-a");
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.mutations), []);
});

test("连接重试再次失败显示本次错误，不回显前一次超时", async (t) => {
  const { page } = await setup(t);
  await startConnect(page);
  await finishConnect(page, previousFailure);
  await startConnect(page);
  await finishConnect(page, currentFailure);
  await page.getByRole("alert").filter({ hasText: currentFailure }).waitFor();
  assert.equal(await page.getByText(previousFailure, { exact: true }).count(), 0);
  assert.equal(await page.getByRole("alert").count(), 1);
  await capture(page, "retry-failure");
});

test("连接重试不清理其它业务提示，成功后其它操作错误仍正常回显", async (t) => {
  const { page, panel } = await setup(t);
  await startConnect(page);
  await finishConnect(page);
  await panel.getByRole("button", { name: "刷新页面列表", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: unrelatedFailure }).waitFor();
  await panel.getByRole("button", { name: "断开连接", exact: true }).click();
  await startConnect(page);
  await finishConnect(page, previousFailure);
  await startConnect(page);
  assert.equal(await page.getByRole("alert").filter({ hasText: unrelatedFailure }).count(), 1);
  assert.equal(await page.getByText(previousFailure, { exact: true }).count(), 0);
  await finishConnect(page);
  await panel.getByText(connectedMessage, { exact: true }).waitFor();
  assert.equal(await page.getByRole("alert").filter({ hasText: unrelatedFailure }).count(), 1);
  await page.getByRole("button", { name: "关闭提示", exact: true }).click();
  await panel.getByRole("button", { name: "核对字段／处理待办", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: unrelatedFailure }).waitFor();
  assert.equal(await panel.getByText(connectedMessage, { exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => window.__browserPanelFixture.state.connected), true);
  await capture(page, "unrelated-error-preserved");
});

test("直接补空前核对冲突，取消不换档，确认后填入明确选择的版本", async (t) => {
  const { page, panel, application, profile, launch } = await setupLinkedPage(t);
  await application.selectOption("application-a");
  await launch.click();
  await profile.selectOption("version-b");
  const blank = panel.getByRole("button", { name: "补充填写", exact: true });
  const dialog = page.getByRole("dialog", { name: "选择本次填写档案" });
  await blank.click();
  assert.match(await dialog.innerText(), /合成档案 · V1.*合成档案 · V2/s);
  assert.equal(await page.evaluate(() => window.__browserPanelFixture.state.needsProfileConfirmation), true);
  await dialog.getByRole("button", { name: "取消" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__browserPanelFixture.state.needsProfileConfirmation), false);
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands), []);
  await blank.click();
  await dialog.getByRole("button", { name: "使用所选档案" }).click();
  await dialog.waitFor({ state: "hidden" });
  await panel.getByRole("button", { name: "一键填写", exact: true }).click();
  const commands = await page.evaluate(() => window.__browserPanelFixture.commands);
  assert.deepEqual(commands.map(({ kind, mode, runId, profileVersionId }) => [kind, mode, runId, profileVersionId]), [
    ["switch_profile", undefined, "run-a", "version-b"],
    ["fill", "blank", "run-a", "version-b"],
    ["fill", "full", "run-a", "version-b"],
  ]);
});

test("先手选后开助手再关联申请，补空前核对归属，新任务不改原记录", async (t) => {
  const { page, panel, profile, application, launch } = await setupLinkedPage(t);
  await profile.selectOption("version-b");
  await launch.click();
  await application.selectOption("application-a");
  const blank = panel.getByRole("button", { name: "补充填写", exact: true });
  await blank.click();
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.innerText(), /未关联.*合成公司A.*合成档案 · V1.*合成档案 · V2/s);
  await dialog.getByRole("button", { name: "取消" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands), []);
  await blank.click();
  await dialog.getByRole("button", { name: "使用申请档案" }).click();
  await dialog.waitFor({ state: "hidden" });
  const { history, commands } = await page.evaluate(() => window.__browserPanelFixture);
  assert.deepEqual(history.map((r) => [r.applicationId, r.profileVersionId]), [
    ["application-a", "version-a"], [null, "version-b"],
  ]);
  assert.deepEqual(commands, [{ kind: "fill", runId: history[0].id, mode: "blank", profileVersionId: "version-a" }]);
});

test("显式选回当前档案保留已应用的临时值，重新编辑后使用新值", async (t) => {
  const { page, panel, profile, application, launch } = await setupLinkedPage(t);
  await application.selectOption("application-a");
  await panel.getByText("仅本次填写的临时值（不修改档案）").click();
  const name = panel.getByLabel("基本信息 · 姓名", { exact: true });
  await name.fill("初次临时值");
  await launch.click();
  await profile.selectOption("version-b");
  const apply = panel.getByRole("button", { name: "换档／应用仅本次值" });
  await apply.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "使用申请档案" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await name.inputValue(), "初次临时值");
  await name.fill("重新编辑");
  await apply.click();
  await panel.getByRole("button", { name: "清除临时值" }).click();
  assert.equal(await name.inputValue(), "合成档案姓名");
  await apply.click();
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands.map(
    (c) => c.selection.basic.name)), ["初次临时值", "重新编辑", "合成档案姓名"]);
});

test("从悬浮窗换档使旧的草稿和下一步确认失效，重新确认只操作当前页面", async (t) => {
  const { page, panel, application, launch } = await setupLinkedPage(t);
  await application.selectOption("application-a");
  await launch.click();
  const dialog = page.getByRole("dialog");
  for (const [label, version] of [["保存明确草稿", "version-b"], ["下一步", "version-a"]]) {
    await panel.getByRole("button", { name: label, exact: true }).click();
    await dialog.waitFor();
    await page.evaluate((v) => {
      window.__browserPanelFixture.activate("application-a", v);
      window.dispatchEvent(new Event("focus"));
    }, version);
    await dialog.waitFor({ state: "hidden", timeout: 3500 });
  }
  await panel.getByRole("button", { name: "保存明确草稿" }).click();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const { commands, state } = await page.evaluate(() => window.__browserPanelFixture);
  assert.deepEqual(commands, [{ kind: "advance", runId: "run-a", profileVersionId: "version-a",
    documentId: "page", generation: state.generation, saveDraft: true, confirmed: true }]);
});

test("改绑后恢复旧任务和直接填写都列出两份档案，取消后原任务保留", async (t) => {
  const { page, panel, profile, application, launch } = await setupLinkedPage(t);
  await application.selectOption("application-a");
  await launch.click();
  const tab = (name) => page.getByRole("navigation").getByRole("button", { name }).click();
  await tab("投递看板");
  await page.getByTitle("合成公司A · 合成岗位A", { exact: true }).click();
  await page.getByRole("button", { name: "编辑申请" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("关联档案版本").selectOption("version-b");
  await dialog.getByRole("button", { name: "保存申请" }).click();
  await dialog.waitFor({ state: "hidden" });
  await tab("浏览器填写");
  assert.equal(await profile.inputValue(), "version-b");
  await panel.getByText("历史填写记录（重连不恢复字段覆盖权）").click();
  await panel.getByRole("button", { name: "在所选页面恢复" }).click();
  assert.match(await dialog.innerText(), /申请档案.*V2.*历史任务.*V1/);
  await dialog.getByRole("button", { name: "取消" }).click();
  await dialog.waitFor({ state: "hidden" });
  // 看板已改绑，用户选回旧版本，补空发生在下一次状态轮询之前。
  await profile.selectOption("version-a");
  await panel.getByRole("button", { name: "补充填写", exact: true }).evaluate((button) => {
    window.__browserPanelFixture.state.needsProfileConfirmation = true;
    button.click();
  });
  await dialog.waitFor({ timeout: 3500 });
  assert.match(await dialog.innerText(), /申请档案.*V2.*所选档案.*V1/);
  await dialog.getByRole("button", { name: "取消" }).click();
  await profile.selectOption("version-b");
  await panel.getByRole("button", { name: "一键填写", exact: true }).click();
  assert.match(await dialog.innerText(), /当前任务档案.*V1.*申请档案.*V2/);
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands), []);
  // 改绑通知可能先于下一次状态轮询，保留原档案也要明确解锁。
  await dialog.getByRole("button", { name: "使用当前任务档案" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await profile.inputValue(), "version-a");
  await profile.selectOption("version-b");
  await panel.getByRole("button", { name: "一键填写", exact: true }).click();
  await dialog.getByRole("button", { name: "使用申请档案" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands.map((c) =>
    [c.kind, c.profileVersionId])), [
    ["switch_profile", "version-a"], ["fill", "version-a"],
    ["switch_profile", "version-b"], ["fill", "version-b"],
  ]);
});

test("AI 起草授权仅适用于已核对的当前字段和任务版本，选档不一致时禁止发送", async (t) => {
  const { page, panel } = await setup(t, { applications: true });
  await page.evaluate(() => {
    window.__browserPanelFixture.fields = ["个人介绍", "职业规划"].map((label, i) => ({
      id: "f" + i, label, fieldToken: "token" + i, type: "textarea", section: "开放题",
    }));
  });
  await panel.getByRole("button", { name: "核对字段／处理待办" }).click();
  const field = panel.getByLabel("当前页面字段");
  await field.selectOption("f0");
  const consent = panel.getByRole("checkbox", { name: /允许把当前字段.*合成档案 · V1/ });
  const send = panel.getByRole("button", { name: "AI匹配／起草" });
  assert.ok(await consent.isDisabled());
  await panel.getByLabel("关联申请（可选）").selectOption("application-a");
  await consent.check();
  await field.selectOption("f1");
  assert.ok(await send.isDisabled());
  await consent.check();
  await panel.getByLabel("填写档案").selectOption("version-b");
  assert.ok(await consent.isDisabled());
  assert.ok(await send.isDisabled());
  await panel.getByLabel("填写档案").selectOption("version-a");
  assert.ok(await send.isDisabled());
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands), []);
  await consent.check();
  await send.click();
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.commands), [
    { kind: "draft", runId: "run-a", profileVersionId: "version-a", fieldId: "f1", fieldToken: "token1" },
  ]);
});

test("恢复历史任务只固定这次的版本，再选另一份申请会自动跟随", async (t) => {
  const { page, panel, profile, application, launch } = await setupLinkedPage(t);
  await application.selectOption("application-b");
  await launch.click();
  await application.selectOption("application-a");
  assert.equal(await profile.inputValue(), "version-a");
  await panel.getByText("历史填写记录（重连不恢复字段覆盖权）").click();
  await panel.getByRole("button", { name: "在所选页面恢复" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await profile.inputValue(), "version-b");
  await application.selectOption("application-a");
  assert.equal(await profile.inputValue(), "version-a");
});

test("配套附件替换只向明确的简历入口提供确认按钮", async (t) => {
  const { page, panel } = await setup(t);
  await startConnect(page);
  await finishConnect(page);
  await page.evaluate(() => {
    window.__browserPanelFixture.activate(null, "version-a");
    const common = { type: "file", section: "求职材料", value: "", options: [], path: null,
      required: false, disabled: false, touched: false };
    window.__browserPanelFixture.fields = [
      { ...common, id: "portfolio", label: "作品集", resumeUpload: false },
      { ...common, id: "resume", label: "简历", resumeUpload: true, fieldToken: "page-A-resume-A" },
    ];
    window.__browserPanelFixture.uploads = [];
  });
  await panel.getByRole("button", { name: "核对字段／处理待办" }).click();
  const field = panel.getByLabel("当前页面字段"), replace = panel.getByRole("button", { name: "确认替换配套附件" });
  await field.selectOption("portfolio");
  await panel.getByText("未确认是简历上传入口，请在网站核对附件用途。").waitFor();
  assert.equal(await replace.count(), 0);
  await field.selectOption("resume");
  await replace.click();
  const dialog = page.getByRole("dialog", { name: "替换已有附件" });
  await dialog.getByRole("button", { name: "取消" }).click();
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.uploads), []);
  await replace.click();
  await page.evaluate(() => { window.__browserPanelFixture.fields[1].fieldToken = "page-B-resume-B"; });
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await page.getByText("页面或配套简历已变化，请重新核对。", { exact: true }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.uploads), []);
  await dialog.getByRole("button", { name: "取消" }).click();
  await panel.getByRole("button", { name: "核对字段／处理待办" }).click();
  await field.selectOption("resume");
  await replace.click();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.uploads), [
    { kind: "upload", fieldId: "resume", fieldToken: "page-B-resume-B", confirmed: true },
  ]);
});

test("确认岗位B只把B记已投，刷新旧任务不改目标也不套用A档案", async (t) => {
  const { page, panel } = await setup(t, { applications: true });
  assert.ok(await panel.getByRole("button", { name: "我已在网站完成提交", exact: true }).isDisabled());
  await panel.getByLabel("关联申请（可选）").selectOption("application-b");
  await panel.getByRole("button", { name: "我已在网站完成提交", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "确认已经实际提交", exact: true });
  const displayed = await dialog.innerText();
  await capture(page, "submission-confirmation");
  const polls = await page.evaluate(() => {
    const fixture = window.__browserPanelFixture;
    fixture.run = { ...fixture.run, id: "refreshed-run", applicationId: "application-b" };
    return fixture.statusCalls;
  });
  await page.waitForFunction((count) => window.__browserPanelFixture.statusCalls > count, polls);
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await capture(page, "submission-result");
  const result = await page.evaluate(() => ({ mutations: window.__browserPanelFixture.mutations, applications: window.__browserPanelFixture.applications }));
  assert.deepEqual(result.mutations.filter((mutation) => mutation.kind === "confirm_submitted").map((mutation) => mutation.id), ["application-b"]);
  assert.equal(result.applications.find((item) => item.id === "application-a").stage, "pending");
  assert.equal(result.applications.find((item) => item.id === "application-b").stage, "applied");
  assert.equal(result.applications.find((item) => item.id === "application-b").profileVersionId, "version-b");
  assert.ok(displayed.includes("合成公司B") && displayed.includes("合成岗位B"));
});

test("同一申请提交时同步该任务档案，取消确认则不修改申请", async (t) => {
  const { page, panel } = await setup(t, { applications: true });
  const polls = await page.evaluate(() => {
    window.__browserPanelFixture.run.profileVersionId = "version-b";
    return window.__browserPanelFixture.statusCalls;
  });
  await page.waitForFunction((count) => window.__browserPanelFixture.statusCalls > count, polls);
  await panel.getByLabel("关联申请（可选）").selectOption("application-a");
  const submit = panel.getByRole("button", { name: "我已在网站完成提交", exact: true });
  await submit.click();
  const dialog = page.getByRole("dialog", { name: "确认已经实际提交", exact: true });
  assert.ok((await dialog.innerText()).includes("合成公司A · 合成岗位A"));
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.mutations), []);
  await submit.click();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const result = await page.evaluate(() => ({ mutations: window.__browserPanelFixture.mutations, applications: window.__browserPanelFixture.applications }));
  assert.deepEqual(result.mutations.map(({ kind, id }) => ({ kind, id })), [
    { kind: "update_application", id: "application-a" },
    { kind: "confirm_submitted", id: "application-a" },
  ]);
  assert.equal(result.applications.find((item) => item.id === "application-a").profileVersionId, "version-b");
  assert.equal(result.applications.find((item) => item.id === "application-a").stage, "applied");
  assert.equal(result.applications.find((item) => item.id === "application-b").stage, "pending");
  await capture(page, "same-application-profile-linked");
});

test("开放题确认绑定检查到的问题，刷新失败保留回答并可重新检查后写入", async (t) => {
  const { page, panel } = await setup(t);
  await startConnect(page);
  await finishConnect(page);
  await page.evaluate(() => {
    window.__browserPanelFixture.activate(null, "version-a");
    window.__browserPanelFixture.fields = [{ id: "f1", fieldToken: "document-A-question-A", label: "问题A", section: "开放题", type: "textarea", value: "", path: null,
      options: [], required: false, disabled: false, touched: false },
      { id: "f2", label: "邮箱", type: "text", requiresPersonalAction: true, value: "" }];
    window.__browserPanelFixture.writes = [];
  });
  await panel.getByRole("button", { name: "核对字段／处理待办" }).click();
  await panel.getByLabel("当前页面字段").selectOption("f2");
  assert.equal(await panel.getByRole("button", { name: "AI匹配／起草" }).count(), 0);
  assert.equal(await panel.getByLabel("核对后的回答").count(), 0);
  await panel.getByLabel("当前页面字段").selectOption("f1");
  await panel.getByLabel("核对后的回答").fill("只给问题A的合成回答");
  await panel.getByRole("button", { name: "确认回答并写入", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "确认回答后写入", exact: true });
  await page.evaluate(() => {
    const field = window.__browserPanelFixture.fields[0];
    field.fieldToken = "document-B-question-B";
    field.label = "问题B";
  });
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "所选问题或页面已变化" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.writes), []);
  assert.equal(await panel.getByLabel("核对后的回答").inputValue(), "只给问题A的合成回答");
  await capture(page, "stale-answer-preserved");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await panel.getByRole("button", { name: "核对字段／处理待办" }).click();
  await panel.getByLabel("当前页面字段").selectOption("f1");
  await panel.getByLabel("核对后的回答").fill("明确给问题B的合成回答");
  await panel.getByRole("button", { name: "确认回答并写入", exact: true }).click();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.__browserPanelFixture.writes), [
    { kind: "write_answer", fieldId: "f1", fieldToken: "document-B-question-B", value: "明确给问题B的合成回答", confirmed: true, question: "问题B" },
  ]);
  assert.equal(await panel.getByLabel("当前页面字段").inputValue(), "");
  assert.equal(await panel.getByRole("button", { name: "确认回答并写入", exact: true }).count(), 0);
  await capture(page, "fresh-answer-written");
});
