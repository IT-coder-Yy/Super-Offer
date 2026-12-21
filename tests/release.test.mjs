import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkSignature, dmgProof, projectVersion, takeSigningCredentials, targets, testedHosts } from "../scripts/release.mjs";
import { acceptedRun, prepareRelease, releaseKeys } from "../scripts/verify-release.mjs";
import { publishRelease } from "../scripts/publish-release.mjs";
import { createHash } from "node:crypto";

const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");
const signer = (env, ...args) => execFileSync(process.execPath, [cli, "signer", ...args],
  { stdio: "ignore", windowsHide: true, env });

test("构建子进程保留工具路径和公钥，私钥、路径和口令只交给签名", () => {
  const build = { PATH: process.env.PATH, SUPER_OFFER_UPDATE_PUBLIC_KEY: "public", CARGO_TARGET_DIR: "target" };
  const secrets = { TAURI_SIGNING_PRIVATE_KEY: "test", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "test",
    tauri_signing_private_key_path: "test.key", TAURI_PRIVATE_KEY: "old", TAURI_PRIVATE_KEY_PATH: "old.key",
    TAURI_PRIVATE_KEY_PASSWORD: "old", TAURI_KEY_PASSWORD: "old" };
  const env = { ...build, ...secrets };
  const signing = takeSigningCredentials(env);
  assert.deepEqual(env, build);
  assert.deepEqual(signing, secrets);
});

test("出包时用实际 Tauri 签名核对文件、版本和目标公钥", t => {
  const root = mkdtempSync(join(tmpdir(), "super-offer-sign-"));
  const key = join(root, "test.key");
  const file = join(root, "test.bin");
  t.after(() => {
    for (const path of [key, key + ".pub", file, file + ".sig"]) rmSync(path, { force: true });
    rmdirSync(root);
  });
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  const data = Buffer.from("受控更新清单");
  writeFileSync(file, data);
  signer(env, "generate", "--ci", "-w", key);
  env.TAURI_SIGNING_PRIVATE_KEY_PATH = key;
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  signer(env, "sign", "--app-version", "1.2.3", file);
  const publicKey = readFileSync(key + ".pub", "utf8");
  const signature = readFileSync(file + ".sig", "utf8");
  checkSignature(publicKey, signature, "1.2.3", data);
  const insert = text => text.slice(0, 8) + " " + text.slice(8);
  const spaced = (value, index) => {
    const lines = Buffer.from(value, "base64").toString().split("\n");
    lines[index] = insert(lines[index]);
    return Buffer.from(lines.join("\n")).toString("base64");
  };
  for (const bad of [insert(publicKey), spaced(publicKey, 1)])
    assert.throws(() => checkSignature(bad, signature, "1.2.3", data), /Base64/);
  for (const bad of [insert(signature), spaced(signature, 1), spaced(signature, 3)])
    assert.throws(() => checkSignature(publicKey, bad, "1.2.3", data), /Base64/);
  assert.throws(() => checkSignature(publicKey, signature, "1.2.3", Buffer.from("替换")));
  assert.throws(() => checkSignature(publicKey, signature, "1.2.4", data));
  const forged = Buffer.from(signature, "base64").toString().replace("version:1.2.3", "version:1.2.4");
  assert.throws(() => checkSignature(publicKey, Buffer.from(forged).toString("base64"), "1.2.4", data));
  assert.throws(() => checkSignature("", signature, "1.2.3", data));
});

test("分步签名仅接受本轮成功构建的源码、目标、公钥和两个原始附件", t => {
  const root = mkdtempSync(join(tmpdir(), "super-offer-bundle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = file => join(root, file);
  const write = (file, data) => {
    mkdirSync(dirname(path(file)), { recursive: true });
    writeFileSync(path(file), data);
  };
  for (const file of ["package.json", "package-lock.json", "index.html", "tsconfig.json", "vite.config.ts",
    "THIRD_PARTY_NOTICES.md", "scripts", "assets", "src", "browser", "node_modules/playwright-core/package.json",
    "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/Tauri.toml", "src-tauri/build.rs", "src-tauri/Info.plist",
    "src-tauri/src", "src-tauri/capabilities", "src-tauri/migrations", "src-tauri/knowledge"])
    cpSync(file, path(file), { recursive: true });
  const target = "x86_64-unknown-linux-gnu", version = "1.2.3";
  const key = path("test.key");
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, SUPER_OFFER_BUILD_TARGET: target,
    SUPER_OFFER_REHEARSAL_PORT: "27481", SUPER_OFFER_REHEARSAL_VERSION: version };
  signer(env, "generate", "--ci", "-w", key);
  env.SUPER_OFFER_UPDATE_PUBLIC_KEY = readFileSync(key + ".pub", "utf8").trim();

  // 只模拟原生构建。打包、步骤间交接、Tauri 签名和验签均执行真实逻辑。
  const elf = Buffer.alloc(20);
  elf.set([0x7f, 0x45, 0x4c, 0x46, 2]);
  elf.writeUInt16LE(62, 18);
  for (const file of [".s0-work/browser-runtime/node", "src-tauri/target/release/super-offer",
    `src-tauri/target/release/bundle/appimage/Super-Offer Rehearsal_${version}_x64.AppImage`]) write(file, elf);
  write("dist/index.html", "<p>测试界面</p>");
  write("build.mjs", `
    import cp from "node:child_process";
    import fs, { appendFileSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const run = cp.execFileSync;
    // 模拟另一进程在制品写完、构建尚未交接时覆盖输出，不依赖定时器。
    const write = fs.writeFileSync;
    fs.writeFileSync = (path, ...args) => {
      write(path, ...args);
      if (process.env.SWAP_BUILD && String(path).endsWith(".ui.zip"))
        write(process.env.SWAP_BUILD, "另一份制品");
    };
    cp.execFileSync = (exe, args, options) => {
      if (exe === "rustc") return "host: ${target}";
      if (args[1] === "build") return;
      const result = run(exe, [${JSON.stringify(cli)}, ...args.slice(1)], options);
      if (process.env.SWAP_UI) {
        appendFileSync("sign-calls", "x");
        writeFileSync(process.env.SWAP_UI, "替换界面包");
      }
      return result;
    };
    syncBuiltinESMExports();`);
  const run = (mode, options) => execFileSync(process.execPath,
    ["--import", "./build.mjs", resolve("scripts/release.mjs"), mode],
    { cwd: root, windowsHide: true, encoding: "utf8", stdio: "pipe", env: { ...env, ...options } });
  const prefix = `.s0-work/rehearsal/v${version}/super-offer-${target}.`;
  const sign = options => run("--sign", { TAURI_SIGNING_PRIVATE_KEY_PATH: key,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "", ...options });
  const build = () => run("--build").match(/^SUPER_OFFER_BUILD_SHA256=([a-f0-9]{64})$/m)[1];
  const old = build();
  const current = build();
  assert.throws(() => sign(), /请先完成 --build/);
  assert.throws(() => sign({ SUPER_OFFER_BUILD_SHA256: old }), /与本次构建不符/);
  env.SUPER_OFFER_BUILD_SHA256 = current;
  assert.throws(() => sign({ SUPER_OFFER_BUILD_TARGET: "x86_64-pc-windows-msvc" }), /请先完成 --build/);
  assert.throws(() => sign({ SUPER_OFFER_UPDATE_PUBLIC_KEY: "other" }), /与本次构建不符/);
  for (const file of ["src-tauri/src/lib.rs", "src/App.tsx", prefix + "AppImage", prefix + "ui.zip",
    `.s0-work/bundle-${target}/pending-sign`]) {
    const data = readFileSync(path(file));
    write(file, Buffer.alloc(data.length));
    assert.throws(() => sign(), /与本次构建不符/);
    write(file, data);
  }
  const unsigned = () => ["AppImage.sig", "ui.zip.sig", "json"].every(file => !existsSync(path(prefix + file)));
  assert.ok(unsigned());
  sign();
  const manifest = JSON.parse(readFileSync(path(prefix + "json"), "utf8"));
  checkSignature(env.SUPER_OFFER_UPDATE_PUBLIC_KEY, manifest.signature, version, Buffer.from(manifest.body));
  assert.throws(() => sign(), /请先完成 --build/);
  const { fingerprint, ui, hosts } = JSON.parse(manifest.body);
  assert.deepEqual(hosts, []);
  const pass = { target, version, fingerprint, uiSha256: ui.sha256, host: "1.0.0", loaded: true, previousReadBack: true };
  const second = { ...pass, host: "1.1.0" };
  for (const [records, expected] of [
    [JSON.stringify([pass, { ...pass, target: "aarch64-apple-darwin", host: "1.1.0" }]), [pass.host]],
    [JSON.stringify([pass, second]), [pass.host, second.host]],
    [JSON.stringify([pass, { ...second, uiSha256: "过期" }]), [pass.host]],
    [JSON.stringify([pass, null]), [pass.host]],
    [JSON.stringify([{ ...pass, uiSha256: "过期" }]), []], ["bad", []],
  ]) {
    sign({ SUPER_OFFER_BUILD_SHA256: build(), SUPER_OFFER_UI_RECEIPTS_JSON: records });
    const signed = JSON.parse(readFileSync(path(prefix + "json"), "utf8"));
    checkSignature(env.SUPER_OFFER_UPDATE_PUBLIC_KEY, signed.signature, version, Buffer.from(signed.body));
    assert.deepEqual(JSON.parse(signed.body).hosts, expected);
  }
  for (const mode of ["--build", ""]) for (const file of [prefix + "AppImage", prefix + "ui.zip"]) {
    assert.throws(() => run(mode, { SWAP_BUILD: file, TAURI_SIGNING_PRIVATE_KEY_PATH: key,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" }), /与本次构建不符/);
    assert.equal(readFileSync(path(file), "utf8"), "另一份制品");
    assert.ok(unsigned());
    assert.throws(() => sign(), /请先完成 --build/);
  }
  env.SUPER_OFFER_BUILD_SHA256 = build();
  assert.ok(unsigned());
  assert.throws(() => sign({ SWAP_UI: prefix + "ui.zip" }), /签名期间文件有变化/);
  assert.equal(readFileSync(path("sign-calls"), "utf8"), "x");
  assert.ok(unsigned());
  env.SUPER_OFFER_BUILD_SHA256 = build();
  assert.throws(() => run("--build", { SUPER_OFFER_UPDATE_PUBLIC_KEY: env.SUPER_OFFER_UPDATE_PUBLIC_KEY.slice(0, 4) +
    " " + env.SUPER_OFFER_UPDATE_PUBLIC_KEY.slice(4) }), /Base64/);
  assert.throws(() => run("--build", { SUPER_OFFER_UPDATE_PUBLIC_KEY: "" }), /缺少目标更新公钥/);
  assert.throws(() => sign(), /请先完成 --build/);
});

test("只有与本次构建一致且通过数据回读的记录才能参与界面更新", () => {
  const pass = { target: "aarch64-apple-darwin", host: "1.0.0", version: "1.0.1",
    fingerprint: "a".repeat(64), uiSha256: "b".repeat(64), loaded: true, previousReadBack: true };
  const hosts = entries => testedHosts(entries, pass.target, pass.version, pass.fingerprint, pass.uiSha256);
  assert.deepEqual(hosts([]), []);
  assert.deepEqual(hosts([pass]), [pass.host]);
  const other = { ...pass, host: "0.9.9" };
  const failed = { ...other, previousReadBack: false };
  assert.deepEqual(hosts([pass, pass, other, failed]), [pass.host]);
  assert.deepEqual(hosts([failed, other, pass]), [pass.host]);
  assert.deepEqual(hosts([pass, { ...failed, target: "x86_64-apple-darwin" }, other]), [pass.host, other.host]);
  for (const change of [{ target: "x86_64-apple-darwin" }, { version: "1.0.2" },
    { host: "*" }, { host: ["1.0.0"] }, { host: "01.0.0" }, { host: "18446744073709551616.0.0" },
    { fingerprint: "x" }, { uiSha256: "y" }, { loaded: false }, { previousReadBack: false }]) {
    assert.deepEqual(hosts([{ ...pass, ...change }]), []);
  }
});

function signedArtifacts(t) {
  const root = mkdtempSync(join(tmpdir(), "super-offer-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, "artifacts");
  const version = projectVersion();
  const tag = "v" + version;
  const vars = {};
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const win = "x86_64-pc-windows-msvc";
  const arm = "aarch64-apple-darwin";
  const prefix = target => join(input, "super-offer-" + target, "super-offer-" + target + ".");
  let changeWindowsManifest, changeArmManifest;
  for (const [target, ext, name] of [
    [win, "setup.exe", "UPDATE_WINDOWS_X64"], [arm, "app.tar.gz", "UPDATE_MACOS_ARM64"],
    ["x86_64-apple-darwin", "app.tar.gz", "UPDATE_MACOS_X64"],
    ["x86_64-unknown-linux-gnu", "AppImage", "UPDATE_LINUX_X64"],
  ]) {
    const key = join(root, target + ".key");
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
    signer(env, "generate", "--ci", "-w", key);
    vars[name] = readFileSync(key + ".pub", "utf8");
    env.TAURI_SIGNING_PRIVATE_KEY_PATH = key;
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
    const file = prefix(target);
    mkdirSync(dirname(file), { recursive: true });
    const sign = (path, data) => {
      writeFileSync(path, data);
      signer(env, "sign", "--app-version", version, path);
      return { signature: readFileSync(path + ".sig", "utf8").trim(), bytes: data.length, sha256: hash(data) };
    };
    const full = sign(file + ext, Buffer.from(ext + target));
    const ui = sign(file + "ui.zip", Buffer.from("ui-" + target));
    const manifest = (change = {}) => {
      const body = JSON.stringify({ identifier: "io.superoffer.desktop", target, version,
        fingerprint: hash(target), hosts: [], full, ui, ...change });
      const { signature } = sign(join(root, "manifest"), Buffer.from(body));
      const envelope = JSON.stringify({ body, signature });
      writeFileSync(file + "json", envelope);
      if (ext === "app.tar.gz") {
        const dmg = Buffer.concat([Buffer.from(target), Buffer.alloc(512)]);
        dmg.write("koly", dmg.length - 512);
        dmg.writeUInt32BE(4, dmg.length - 508);
        dmg.writeUInt32BE(512, dmg.length - 504);
        sign(file + "dmg", dmg);
        const proof = sign(join(root, "binding"), dmgProof(target, envelope, dmg));
        writeFileSync(file + "dmg.proof.sig", proof.signature);
      }
    };
    manifest();
    if (target === win) changeWindowsManifest = manifest;
    if (target === arm) changeArmManifest = manifest;
  }
  return { root, input, tag, vars, prefix, win, arm, changeWindowsManifest, changeArmManifest, hash };
}

test("四套 Tauri 签名全部匹配后才生成发行校验表，拒绝缺件、替换、混版和演练清单", t => {
  const { root, input, tag, vars, prefix, win, arm, changeWindowsManifest, changeArmManifest, hash } = signedArtifacts(t);
  assert.throws(() => releaseKeys({}), /未配置/);
  assert.throws(() => releaseKeys({ ...vars, UPDATE_MACOS_X64: vars.UPDATE_MACOS_ARM64 }), /独立/);
  const key = vars.UPDATE_WINDOWS_X64;
  assert.throws(() => releaseKeys({ ...vars, UPDATE_WINDOWS_X64: key.slice(0, 5) + " " + key.slice(5) }), /Base64/);
  // 对照工作流的静态矩阵和实际验签所选公钥，避免另抄一份平台表。
  const workflow = readFileSync(".github/workflows/package.yml", "utf8");
  const rows = workflow.split(/\r?\n/).filter(line => line.includes(" target: "));
  const keys = releaseKeys(vars);
  assert.equal(rows.length, Object.keys(targets).length);
  for (const [target, [bundles, ext]] of Object.entries(targets)) {
    const row = rows.find(line => line.includes("target: " + target + ","));
    assert.ok(row, target);
    const variable = row.match(/key: (\w+)/)?.[1];
    assert.equal(keys[target], vars[variable], target);
    assert.ok(workflow.includes(variable + ": ${{ vars." + variable + " }}"), variable);
    assert.ok(row.replaceAll("'", "").includes("bundles: " + bundles + ","), target);
    const glob = ext === "app.tar.gz" ? "dmg/*.dmg" : bundles + (ext === "setup.exe" ? "/*-" : "/*.") + ext;
    assert.ok(row.includes("file: '" + glob + "'"), target);
  }
  const output = join(root, "release");
  const prepare = (ref = tag) => prepareRelease(input, output, ref, vars);
  assert.throws(() => prepare(tag + "-rc.1"), /标签/);
  const reject = reason => {
    assert.throws(() => prepare(), reason);
    assert.equal(existsSync(join(output, "SHA256SUMS.txt")), false);
    rmSync(output, { recursive: true, force: true });
  };
  const extra = prefix(win) + "private.key";
  writeFileSync(extra, "无关文件");
  reject();
  rmSync(extra);
  for (const path of [prefix(win) + "setup.exe", prefix(arm) + "dmg", prefix(arm) + "ui.zip.sig", prefix(arm) + "dmg.proof.sig"]) {
    const original = readFileSync(path);
    rmSync(path);
    reject();
    writeFileSync(path, "替换");
    reject();
    writeFileSync(path, original);
  }
  const image = prefix(arm) + "dmg";
  const other = readFileSync(image);
  cpSync(prefix(arm) + "ui.zip", image);
  cpSync(prefix(arm) + "ui.zip.sig", image + ".sig");
  reject(/DMG 镜像格式/);
  other[0] ^= 1;
  writeFileSync(image, other);
  signer({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TAURI_SIGNING_PRIVATE_KEY_PATH: join(root, arm + ".key"),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" }, "sign", "--app-version", tag.slice(1), image);
  reject(/签名未通过/);
  // 镜像字节相同、同版本的另一份有效签名清单也不能沿用上一轮证明。
  const binding = image + ".proof.sig", previous = readFileSync(binding);
  changeArmManifest({ hosts: ["0.0.1"] });
  const current = readFileSync(binding);
  writeFileSync(binding, previous);
  reject(/签名未通过/);
  writeFileSync(binding, current);
  for (const change of [{ identifier: "io.superoffer.rehearsal" }, { version: tag }, { target: arm },
    { full: {} }, { unknown: true }, { hosts: ["bad"] }, { hosts: ["01.0.0"] }, { hosts: [["1.0.0"]] }]) {
    changeWindowsManifest(change);
    reject();
  }
  changeWindowsManifest();
  prepare();
  const sums = readFileSync(join(output, "SHA256SUMS.txt"), "utf8").trim().split("\n");
  assert.equal(sums.length, 24);
  for (const line of sums) {
    const [digest, file] = line.split("  ");
    assert.equal(digest, hash(readFileSync(join(output, file))));
  }
});

test("标签只能选取同一仓库、工作流和提交在 main 上成功完成的候选构建", async () => {
  const repo = "IT-coder-Yy/Super-Offer", sha256 = "a".repeat(64);
  const env = { GITHUB_REPOSITORY: repo, GITHUB_SHA: "1".repeat(40), SUPER_OFFER_ACCEPTED: "123:" + sha256 };
  const select = change => acceptedRun(env, async url => {
    assert.equal(url, "https://api.github.com/repos/" + repo + "/actions/runs/123");
    return Response.json({ id: 123, head_repository: { full_name: repo }, head_branch: "main", head_sha: env.GITHUB_SHA,
      path: ".github/workflows/package.yml", event: "workflow_dispatch", status: "completed", conclusion: "success", ...change });
  });
  assert.deepEqual(await select(), { id: "123", sha256 });
  assert.equal((await select({ path: ".github/workflows/package.yml@main" })).id, "123");
  for (const change of [{ id: 124 }, { head_repository: { full_name: "other" } }, { path: "other" }, { event: "push" },
    { path: ".github/workflows/package.yml@other" },
    { head_branch: "feature" }, { head_sha: "old" }, { status: "queued" }, { conclusion: "failure" }])
    await assert.rejects(select(change), /验收记录/);
  for (const value of ["", "123", "123:abc", "../:" + sha256])
    await assert.rejects(acceptedRun({ ...env, SUPER_OFFER_ACCEPTED: value }, assert.fail), /登记/);
});

test("只在标签推送时发布，核对远端草稿后再公开，中断重试不覆盖已有附件", async t => {
  const { root, input, tag, vars, hash } = signedArtifacts(t);
  const sums = prepareRelease(input, join(root, "candidate"), tag, vars);
  const accepted = "123:" + sums.get("SHA256SUMS.txt");
  const env = { ...vars, GITHUB_REF_NAME: tag, GITHUB_REF: "refs/tags/" + tag, GITHUB_SHA: "1".repeat(40),
    GITHUB_RUN_ID: "1234", SUPER_OFFER_ACCEPTED: accepted, SUPER_OFFER_PREFLIGHT: accepted,
    GH_TOKEN: "test", GITHUB_EVENT_NAME: "push", GITHUB_REPOSITORY: "IT-coder-Yy/Super-Offer" };
  const repo = "/repos/" + env.GITHUB_REPOSITORY;
  const candidate = { id: 123, head_repository: { full_name: env.GITHUB_REPOSITORY }, head_branch: "main",
    head_sha: env.GITHUB_SHA, path: ".github/workflows/package.yml", event: "workflow_dispatch", status: "completed", conclusion: "success" };
  let draft, failAt = 2, moved = false, attempts = 0, incomplete = false, changed, newer = false;
  const artifacts = [];
  const writes = [];
  const mock = async (url, { method = "GET", body }) => {
    const { pathname, searchParams, host } = new URL(url);
    if (method === "GET") {
      if (pathname === repo + "/actions/runs/123") return Response.json(candidate);
      if (pathname === repo + "/actions/runs/9876/artifacts") return Response.json({ artifacts: [] });
      if (pathname === repo + "/actions/runs/1234/artifacts") {
        assert.equal(searchParams.get("name"), "release-draft.txt");
        return Response.json({ artifacts });
      }
      if (pathname === repo + "/commits/tags/" + tag) return Response.json({ sha: moved ? "other" : env.GITHUB_SHA });
      if (pathname === repo + "/releases") {
        const releases = draft ? [draft] : [];
        if (newer && draft.assets.length === 25) releases.push({ tag_name: "v999.0.0", draft: false });
        return Response.json(releases);
      }
      assert.equal(pathname, repo + "/releases/42");
      if (incomplete) return Response.json({ ...draft, assets: draft.assets.slice(1) });
      return Response.json({ ...draft, ...changed });
    }
    if (method === "PATCH") {
      assert.equal(draft.assets.length, 25);
      assert.equal(pathname, repo + "/releases/42");
      assert.equal(Object.hasOwn(JSON.parse(body), "prerelease"), false);
      writes.push("publish");
      Object.assign(draft, JSON.parse(body));
    } else if (pathname === repo + "/releases") {
      writes.push("draft");
      draft = { ...JSON.parse(body), id: 42, assets: [], author: { login: "github-actions[bot]" },
        upload_url: "https://uploads.github.com" + repo + "/releases/42/assets{?name,label}" };
      assert.equal(draft.draft, true);
      assert.equal(draft.prerelease, false);
      assert.equal(draft.generate_release_notes, true);
      draft.body += "## 更新内容\r\n- 自动生成的说明";
    } else {
      assert.equal(host, "uploads.github.com");
      const name = searchParams.get("name");
      if (draft.assets.length === failAt) {
        draft.assets.push({ name, state: "starter", size: 0, digest: null });
        return new Response(null, { status: 502 });
      }
      writes.push(name);
      draft.assets.push({ name, state: "uploaded", digest: "sha256:" + hash(body) });
    }
    return Response.json(draft);
  };
  const publish = overrides => publishRelease(input, join(root, "out" + attempts++), { ...env, ...overrides }, mock);
  for (const event of ["pull_request", "workflow_dispatch"]) await assert.rejects(publish({ GITHUB_EVENT_NAME: event }), /标签推送/);
  await assert.rejects(publish({ GITHUB_REF: "refs/heads/main" }), /标签推送/);
  const wrong = "123:" + "f".repeat(64);
  for (const value of [undefined, wrong])
    await assert.rejects(publish({ SUPER_OFFER_PREFLIGHT: value }), /验收/);
  await assert.rejects(publish({ SUPER_OFFER_PREFLIGHT: wrong, SUPER_OFFER_ACCEPTED: wrong }), /验收摘要/);
  draft = { tag_name: "v999.0.0", draft: false };
  await assert.rejects(publish(), /更高版本/);
  assert.deepEqual(writes, []);
  draft = null;
  await assert.rejects(publish(), /502/);
  assert.ok(draft.draft);
  const written = writes.slice();
  // 只重跑失败的发布任务。预检输出保留，草稿、仓库变量和候选运行状态都可能已变。
  const proof = readFileSync(join(root, "release-draft.txt"));
  rmSync(join(root, "release-draft.txt"));
  assert.equal(proof.toString(), draft.id + ":" + hash(draft.body));
  artifacts.push({ name: "release-draft.txt", digest: "sha256:" + hash(proof), expired: false });
  await assert.rejects(publish(), /草稿附件/);
  assert.deepEqual(writes, written);
  assert.equal(draft.assets.pop().state, "starter"); // 模拟维护者核对并移除空占位。
  assert.equal(draft.assets.length, 2);
  const original = draft;
  for (const value of ["", accepted.replace("123:", "124:"), wrong])
    await assert.rejects(publish({ SUPER_OFFER_ACCEPTED: value }), /验收/);
  candidate.conclusion = "failure";
  await assert.rejects(publish(), /验收/);
  candidate.conclusion = "success";
  const receipt = artifacts.pop();
  await assert.rejects(publish(), /草稿/);
  artifacts.push({ ...receipt, expired: true });
  await assert.rejects(publish(), /草稿/);
  artifacts.pop();
  artifacts.push(receipt);
  draft = null;
  await assert.rejects(publish(), /草稿/);
  draft = original;
  const changes = [{ prerelease: true }, { name: "其他草稿" }, { target_commitish: "other" },
    { body: draft.body.replace("自动生成的说明", "被改写的说明") }, { body: draft.body + "\n附加内容" },
    { id: 43, upload_url: draft.upload_url.replace("/42/", "/43/") },
    { body: "手工草稿" }, { body: draft.body.replace("github.com", "example.invalid") }, { author: { login: "user" } }];
  for (const change of changes) {
    draft = { ...original, ...change };
    await assert.rejects(publish(), /草稿/);
  }
  draft = original;
  await assert.rejects(publish({ GITHUB_RUN_ID: "9876" }), /草稿/);
  assert.deepEqual(writes, written);
  moved = true;
  await assert.rejects(publish(), /标签指向/);
  moved = false;
  failAt = -1;
  const first = draft.assets[0].digest;
  draft.assets[0].digest = "sha256:bad";
  await assert.rejects(publish(), /草稿附件/);
  draft.assets[0].digest = first;
  newer = true;
  await assert.rejects(publish(), /更高版本/);
  newer = false;
  incomplete = true;
  await assert.rejects(publish(), /远端附件尚未齐全/);
  assert.equal(draft.draft, true);
  const links = [...draft.body.matchAll(/\/download\/[^/]+\/([^)]*)\)/g)];
  assert.deepEqual(links.map(([, name]) => name).sort(), Object.entries(targets).map(([target, [, ext]]) =>
    "super-offer-" + target + "." + (ext === "app.tar.gz" ? "dmg" : ext)).sort());
  for (const [, name] of links) assert.ok(draft.assets.some(asset => asset.name === name));
  incomplete = false;
  for (changed of [...changes, { id: 43 }, { draft: false }, { tag_name: "v0.0.1" },
    { body: draft.body + "改动" }, { upload_url: "https://uploads.github.com/other" }])
    await assert.rejects(publish(), /草稿状态/);
  changed = undefined;
  assert.ok(!writes.includes("publish"));
  await publish();
  assert.equal(draft.draft, false);
  assert.equal(draft.make_latest, "true");
  assert.equal(writes.at(-1), "publish");
  assert.equal(new Set(writes).size, 27);
  await assert.rejects(publish(), /同名发布/);
  assert.equal(writes.length, 27);
});
