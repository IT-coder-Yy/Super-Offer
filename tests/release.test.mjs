import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkSignature, takeSigningCredentials, testedHosts } from "../scripts/release.mjs";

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
  assert.throws(() => run("--build", { SUPER_OFFER_UPDATE_PUBLIC_KEY: "" }), /缺少目标更新公钥/);
  assert.throws(() => sign(), /请先完成 --build/);
});

test("只有与本次构建一致且通过数据回读的记录才能参与界面更新", () => {
  const pass = { target: "aarch64-apple-darwin", host: "1.0.0", version: "1.0.1",
    fingerprint: "a".repeat(64), uiSha256: "b".repeat(64), loaded: true, previousReadBack: true };
  const hosts = entries => testedHosts(entries, pass.target, pass.version, pass.fingerprint, pass.uiSha256);
  assert.deepEqual(hosts([]), []);
  assert.deepEqual(hosts([pass]), [pass.host]);
  for (const change of [{ target: "x86_64-apple-darwin" }, { version: "1.0.2" },
    { host: "*" }, { fingerprint: "x" }, { uiSha256: "y" }, { loaded: false }, { previousReadBack: false }]) {
    assert.throws(() => hosts([{ ...pass, ...change }]));
  }
});
