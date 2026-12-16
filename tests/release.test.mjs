import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkSignature, takeSigningCredentials, testedHosts } from "../scripts/release.mjs";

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
  const signer = (...args) => execFileSync(process.execPath,
    [resolve("node_modules/@tauri-apps/cli/tauri.js"), "signer", ...args],
    { stdio: "ignore", windowsHide: true, env });
  const data = Buffer.from("受控更新清单");
  writeFileSync(file, data);
  signer("generate", "--ci", "-w", key);
  env.TAURI_SIGNING_PRIVATE_KEY_PATH = key;
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  signer("sign", "--app-version", "1.2.3", file);
  const publicKey = readFileSync(key + ".pub", "utf8");
  const signature = readFileSync(file + ".sig", "utf8");
  checkSignature(publicKey, signature, "1.2.3", data);
  assert.throws(() => checkSignature(publicKey, signature, "1.2.3", Buffer.from("替换")));
  assert.throws(() => checkSignature(publicKey, signature, "1.2.4", data));
  const forged = Buffer.from(signature, "base64").toString().replace("version:1.2.3", "version:1.2.4");
  assert.throws(() => checkSignature(publicKey, Buffer.from(forged).toString("base64"), "1.2.4", data));
  assert.throws(() => checkSignature("", signature, "1.2.3", data));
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
