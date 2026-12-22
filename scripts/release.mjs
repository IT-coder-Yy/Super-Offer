// 每次只构建当前机器的一个目标。这里不持有 GitHub 发布权限。
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

export const targets = {
  "x86_64-pc-windows-msvc": ["nsis", "setup.exe"],
  "x86_64-apple-darwin": ["app,dmg", "app.tar.gz"],
  "aarch64-apple-darwin": ["app,dmg", "app.tar.gz"],
  "x86_64-unknown-linux-gnu": ["appimage", "AppImage"],
};
const sha = data => createHash("sha256").update(data).digest("hex");
const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
const entries = dir => readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))
  .flatMap(e => e.isDirectory() ? entries(dir + "/" + e.name) : [dir + "/" + e.name]);

// 客户端用 semver::Version 读取三个 u64，不接受前导零。
export function isVersion(value) {
  return typeof value === "string" && /^(0|[1-9]\d{0,19})(\.(0|[1-9]\d{0,19})){2}$/.test(value) &&
    value.split(".").every(n => BigInt(n) <= 0xffffffffffffffffn);
}

export function projectVersion() {
  const base = json("package.json").version;
  const lock = json("package-lock.json");
  if (!isVersion(base) ||
      [lock.version, lock.packages[""].version,
       ...["src-tauri/Cargo.toml", "src-tauri/Tauri.toml"].map(p => read(p).match(/^version = "(.+)"$/m)?.[1]),
       read("src-tauri/Cargo.lock").match(/name = "super-offer"\r?\nversion = "(.+)"/)?.[1]]
      .some(v => v !== base)) throw Error("npm、Tauri、Cargo 及锁文件的版本必须一致且为正式版本号。");
  return base;
}

export function checkBinary(path, target) {
  const data = readFileSync(path);
  const valid = target.endsWith("-msvc")
    ? data.readUInt16LE() === 0x5a4d && data.readUInt32LE(data.readUInt32LE(60)) === 0x4550 &&
      data.readUInt16LE(data.readUInt32LE(60) + 4) === 0x8664
    : target.endsWith("-gnu")
      ? data.readUInt32LE() === 0x464c457f && data[4] === 2 && data.readUInt16LE(18) === 62
      : target.endsWith("-darwin") && data.readUInt32LE() === 0xfeedfacf &&
        data.readUInt32LE(4) === (target.startsWith("aarch64") ? 0x100000c : 0x1000007);
  if (!valid) throw Error("架构与目标不符 " + path);
  return data;
}

export function nativeFingerprint(target, publicKey) {
  const paths = ["src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/Tauri.toml",
    ...(target.endsWith("-windows-msvc") ? ["src-tauri/installer-hooks.nsh"] : []),
    "src-tauri/build.rs", "src-tauri/Info.plist", "scripts/prepare-browser.mjs",
    "assets/icon.png", "src/fonts/yozai.woff2", "src/fonts/OFL.txt",
    "src/api.ts", "src/types.ts", "src/browser-types.ts", "src/s3-types.ts", "src/s4-types.ts", "src/audio-types.ts",
    "node_modules/playwright-core/package.json",
    ...["src-tauri/src", "src-tauri/capabilities", "src-tauri/migrations", "src-tauri/knowledge", "browser"].flatMap(entries)];
  const inputs = paths.map(path => {
    if (path.endsWith(".woff2") || path.endsWith(".png")) return [path, sha(readFileSync(path))];
    let data = read(path).replaceAll("\r\n", "\n");
    if (path.endsWith("Cargo.lock"))
      data = data.replace(/(name = "super-offer"\n)version = "[^"]+"/, "$1");
    if (path === "src-tauri/Cargo.toml" || path === "src-tauri/Tauri.toml")
      data = data.replace(/^version = "[^"]+"$/m, "");
    return [path, sha(data)];
  });
  return sha(JSON.stringify([target, publicKey, inputs]));
}

// 界面和构建脚本也要与本次出包一致，但不改变宿主的热更兼容指纹。
function sourceDigest(fingerprint) {
  const files = ["package.json", "package-lock.json", "index.html", "tsconfig.json", "vite.config.ts",
    "THIRD_PARTY_NOTICES.md", ...["src", "assets", "scripts"].flatMap(entries)];
  return sha(JSON.stringify([fingerprint, files.map(path => [path, sha(readFileSync(path))])]));
}

function fileIn(dir, suffix, prefix = "") {
  const files = readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith(suffix));
  if (files.length !== 1) throw Error("请使用独立构建目录，须恰有一个 " + suffix);
  return join(dir, files[0]);
}
export function testedHosts(receipts, target, version, fingerprint, uiHash) {
  if (!Array.isArray(receipts)) throw Error("界面兼容回执应为数组。");
  const passed = new Set(), failed = new Set();
  for (const r of receipts) {
    if (r?.target !== target || !isVersion(r.host)) continue;
    if (r.version === version && r.fingerprint === fingerprint && r.uiSha256 === uiHash &&
        r.loaded === true && r.previousReadBack === true) passed.add(r.host);
    else failed.add(r.host);
  }
  // 同一宿主的回执有冲突时，仅该宿主走整包升级，结果与输入顺序无关。
  return [...passed].filter(host => !failed.has(host));
}

// Buffer.from 会忽略非法字符，客户端的标准 Base64 解码器会拒绝。
function base64(text) {
  const bytes = Buffer.from(text || "", "base64");
  if (!bytes.length || bytes.toString("base64") !== text) throw Error("签名或公钥的 Base64 编码无效。");
  return bytes;
}
const lines = text => new TextDecoder("utf-8", { fatal: true }).decode(base64(text)).split(/\r?\n/);

export function publicKeyBytes(text) {
  const key = base64(lines(text)[1]);
  if (key.length !== 42 || key.toString("latin1", 0, 2) !== "Ed") throw Error("更新公钥格式无效。");
  return key;
}

// 出包时即核对 Tauri CLI 生成的 minisign 签名和受签版本，避免分发错误配对的密钥。
// 客户端仍由 updater 独立验签。
export function checkSignature(publicKey, signature, version, data) {
  const pub = publicKeyBytes(publicKey);
  const [, raw, comment, global] = lines(signature);
  const signed = base64(raw);
  if (signed.length !== 74 || signed.toString("latin1", 0, 2) !== "ED" ||
      !pub.subarray(2, 10).equals(signed.subarray(2, 10)) ||
      !comment?.startsWith("trusted comment: ") || !comment.endsWith("\tversion:" + version))
    throw Error("签名格式、目标公钥或版本不符。");
  const key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: pub.subarray(10).toString("base64url") } });
  const sig = signed.subarray(10);
  const meta = Buffer.concat([sig, Buffer.from(comment.slice("trusted comment: ".length))]);
  if (!verify(null, createHash("blake2b512").update(data).digest(), key, sig) ||
      !verify(null, meta, key, base64(global))) throw Error("签名未通过构建复核。");
}

// 首装镜像单独关联本轮已签名的更新清单，不改变客户端读取的 JSON。
export function dmgProof(target, manifest, bytes) {
  const trailer = bytes.subarray(-512);
  if (bytes.length <= 512 || trailer.toString("latin1", 0, 4) !== "koly" ||
      trailer.readUInt32BE(4) !== 4 || trailer.readUInt32BE(8) !== 512) throw Error("DMG 镜像格式无效。");
  return Buffer.from(JSON.stringify({ file: "super-offer-" + target + ".dmg", type: "dmg",
    bytes: bytes.length, sha256: sha(bytes), manifest: sha(manifest) }));
}

// 在运行任何构建命令前移走签名变量，兼顾旧版 Tauri 名称和 Windows 环境变量大小写。
export function takeSigningCredentials(env) {
  const credentials = {};
  for (const name of Object.keys(env)) {
    if (!/^TAURI_((SIGNING_)?PRIVATE_KEY|KEY_PASSWORD)/i.test(name)) continue;
    credentials[name] = env[name];
    delete env[name];
  }
  return credentials;
}

const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");

async function release(mode) {
  const credentials = takeSigningCredentials(process.env);
  if (mode && mode !== "--build" && mode !== "--sign") throw Error("仅支持 --build 或 --sign。");
  const host = mode === "--sign" ? undefined :
    execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/^host: (.+)$/m)?.[1].trim();
  const target = process.env.SUPER_OFFER_BUILD_TARGET || host;
  if (!Object.hasOwn(targets, target) || (mode !== "--sign" && host !== target)) throw Error("请在目标架构的原生环境构建。");
  const work = resolve(".s0-work", "bundle-" + target);
  const pending = join(work, "pending-sign");
  if (mode !== "--sign") rmSync(pending, { force: true });
  else if (!process.env.SUPER_OFFER_BUILD_SHA256 || !existsSync(pending))
    throw Error("请先完成 --build，并传入本次输出的 SUPER_OFFER_BUILD_SHA256。");
  const base = projectVersion();
  const key = process.env.SUPER_OFFER_UPDATE_PUBLIC_KEY?.trim();
  const exercise = process.env.SUPER_OFFER_REHEARSAL_PORT;
  const version = exercise ? process.env.SUPER_OFFER_REHEARSAL_VERSION : base;
  if (!key || !isVersion(version) ||
      (exercise && (!/^[1-9]\d{0,4}$/.test(exercise) || Number(exercise) > 65535)))
    throw Error("缺少目标更新公钥或构建版本无效。");
  if (mode !== "--sign") publicKeyBytes(key);
  const name = "super-offer-" + target;
  const out = resolve(".s0-work", exercise ? "rehearsal" : "releases", "v" + version);
  mkdirSync(out, { recursive: true });
  mkdirSync(work, { recursive: true });
  const identifier = exercise ? "io.superoffer.rehearsal" : "io.superoffer.desktop";
  const versioned = path => join(out, name + "." + path);
  const installer = versioned(targets[target][1]);
  const ui = versioned("ui.zip");
  const fingerprint = nativeFingerprint(target, key);
  const sources = sourceDigest(fingerprint);
  const env = { ...process.env, SUPER_OFFER_UPDATE_PUBLIC_KEY: key, SUPER_OFFER_NATIVE_HASH: fingerprint,
    SUPER_OFFER_BUILD_TARGET: target, VITE_SUPER_OFFER_VERSION: version };
  let built;
  if (mode !== "--sign") {
    built = await bundle({ target, version, exercise, identifier, work, versioned, env });
    if (sources !== sourceDigest(nativeFingerprint(target, key))) throw Error("构建期间源码有变化，请重新构建。");
  }
  const files = [installer, ui];
  if (target.endsWith("-darwin")) files.push(versioned("dmg"));
  const artifacts = files.map((path, i) => {
    const data = readFileSync(path);
    const sha256 = sha(data);
    if (built && built[i] !== sha256) throw Error("输出文件与本次构建不符，请重新构建。");
    return { bytes: data.length, sha256 };
  });
  const [full, web, dmg] = artifacts;
  if (mode) {
    // 本地只保留本轮标识，可信摘要由构建步骤直接交给签名步骤。
    const id = mode === "--build" ? randomUUID() : read(pending);
    const digest = sha(JSON.stringify({ id, target, identifier, version, exercise, fingerprint, sources, full, web, dmg }));
    if (mode === "--build") {
      writeFileSync(pending, id);
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${digest}\nversion=${version}\n`);
      return console.log("SUPER_OFFER_BUILD_SHA256=" + digest);
    }
    if (digest !== process.env.SUPER_OFFER_BUILD_SHA256) throw Error("签名输入与本次构建不符，请重新构建。");
    rmSync(pending);
  }
  const { SUPER_OFFER_UI_RECEIPTS: receipts, SUPER_OFFER_UI_RECEIPTS_JSON: supplied } = process.env;
  let hosts = [];
  try {
    const records = supplied ? JSON.parse(supplied) : receipts ? json(receipts) : [];
    hosts = testedHosts(records, target, version, fingerprint, web.sha256);
  } catch (error) {
    if (!supplied) throw error;
    console.warn("界面兼容回执无效，本目标只提供整包升级。");
  }
  const changed = "签名期间文件有变化，请重新构建。";
  const sign = (data, expected) => {
    if (expected && sha(data) !== expected) throw Error(changed);
    // 签名工具只读取刚刚核对的字节。完成前不在发布目录留下单件签名。
    const path = join(work, randomUUID());
    writeFileSync(path, data, { flag: "wx", mode: 0o600 });
    try {
      execFileSync(process.execPath, [cli, "signer", "sign", "--app-version", version, path],
        { env: { ...process.env, ...credentials }, stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
      const signature = read(path + ".sig").trim();
      checkSignature(key, signature, version, data);
      return signature;
    } finally {
      rmSync(path, { force: true });
      rmSync(path + ".sig", { force: true });
    }
  };
  full.signature = sign(readFileSync(installer), full.sha256);
  web.signature = sign(readFileSync(ui), web.sha256);
  const body = JSON.stringify({ identifier, target, version, fingerprint, hosts, full, ui: web });
  const manifest = JSON.stringify({ body, signature: sign(Buffer.from(body)) });
  if (dmg) {
    const bytes = readFileSync(versioned("dmg"));
    const proof = dmgProof(target, manifest, bytes);
    dmg.signature = sign(bytes, dmg.sha256);
    dmg.proof = sign(proof);
  }
  if (files.some((path, i) => sha(readFileSync(path)) !== artifacts[i].sha256) ||
      sources !== sourceDigest(nativeFingerprint(target, key))) throw Error(changed);
  writeFileSync(installer + ".sig", full.signature);
  writeFileSync(ui + ".sig", web.signature);
  if (dmg) {
    writeFileSync(versioned("dmg.sig"), dmg.signature);
    writeFileSync(versioned("dmg.proof.sig"), dmg.proof);
  }
  writeFileSync(versioned("json"), manifest);
  console.log("已准备并签名", target, version, out, "原生指纹", fingerprint);
}

async function bundle({ target, version, exercise, identifier, work, versioned, env }) {
  const [bundles, extension] = targets[target];
  const config = join(work, "bundle.json");
  const productName = exercise ? "Super-Offer Rehearsal" : "Super-Offer";
  writeFileSync(config, JSON.stringify(exercise
    ? { identifier, productName, version } : {}));
  execFileSync(process.execPath, [cli, "build", "--ci", "--bundles", bundles, "--config", config,
    "--", "--locked"], { stdio: "inherit", env, windowsHide: true });
  const release = resolve(process.env.CARGO_TARGET_DIR || "src-tauri/target", "release");
  const windows = extension === "setup.exe";
  const node = "node" + (windows ? ".exe" : "");
  checkBinary(join(release, windows ? "super-offer.exe" : "super-offer"), target);
  checkBinary(join(".s0-work/browser-runtime", node), target);
  // 即将替换同目标、同版本的附件。全部签名通过后才重新写入。
  for (const file of ["json", extension + ".sig", "ui.zip.sig", "dmg.sig", "dmg.proof.sig"]) rmSync(versioned(file), { force: true });
  // 从将要写出的字节取摘要。共享输出目录只用于回读核对，不能决定签名内容。
  const save = (suffix, data) => {
    const digest = sha(data);
    writeFileSync(versioned(suffix), data, { mode: suffix === "AppImage" ? 0o755 : 0o644 });
    return digest;
  };
  let full, dmg;
  if (extension === "app.tar.gz") {
    const mac = join(release, "bundle/macos");
    const app = join(mac, productName + ".app");
    checkBinary(join(app, "Contents/MacOS/super-offer"), target);
    checkBinary(join(app, "Contents/Resources/browser-runtime/node"), target);
    dmg = save("dmg", readFileSync(fileIn(join(release, "bundle/dmg"), ".dmg", productName + "_" + version + "_")));
    full = save(extension, execFileSync("tar", ["-czf", "-", "-C", mac, app.slice(mac.length + 1)], { maxBuffer: Infinity }));
  } else {
    const bundle = fileIn(join(release, "bundle", bundles), windows ? "-setup.exe" : ".AppImage", productName + "_" + version + "_");
    full = save(extension, windows ? readFileSync(bundle) : checkBinary(bundle, target));
  }
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const path of entries("dist")) zip.file(path.slice(5), readFileSync(path),
    { date: new Date("2000-01-01T00:00:00Z"), createFolders: false });
  const web = save("ui.zip", await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  return [full, web, dmg];
}
if (import.meta.main) await release(process.argv[2]);
