import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { checkSignature, projectVersion, targets } from "./release.mjs";

const variables = {
  "x86_64-pc-windows-msvc": "UPDATE_WINDOWS_X64",
  "x86_64-apple-darwin": "UPDATE_MACOS_X64",
  "aarch64-apple-darwin": "UPDATE_MACOS_ARM64",
  "x86_64-unknown-linux-gnu": "UPDATE_LINUX_X64",
};
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

export function releaseKeys(env) {
  const keys = {};
  const seen = new Set();
  for (const target of Object.keys(targets)) {
    const name = variables[target];
    const value = env[name]?.trim() || "";
    const raw = Buffer.from(value, "base64").toString().split(/\r?\n/)[1];
    const key = Buffer.from(raw || "", "base64");
    if (key.length !== 42 || key.toString("ascii", 0, 2) !== "Ed") throw Error(name + " 未配置有效的更新公钥");
    seen.add(key.subarray(10).toString("hex"));
    keys[target] = value;
  }
  if (seen.size !== 4) throw Error("每个目标都需要独立的更新密钥");
  return keys;
}

function checkTag(tag) {
  const version = projectVersion();
  if (tag !== "v" + version) throw Error("发布标签必须与项目版本一致，应为 v" + version);
  return version;
}

// 每个平台从同一次 Actions 运行中取独立目录，发布目录只写入核对过的字节。
export function prepareRelease(input, output, tag, env) {
  const version = checkTag(tag);
  const keys = releaseKeys(env);
  const sums = new Map();
  mkdirSync(output);
  for (const [target, [, extension]] of Object.entries(targets)) {
    const name = "super-offer-" + target;
    const dir = join(input, name);
    const files = [extension, "ui.zip"];
    if (target.endsWith("-darwin")) files.push("dmg");
    const allowed = new Set(["json", ...files.flatMap(f => [f, f + ".sig"])].map(f => name + "." + f));
    const entries = readdirSync(dir, { withFileTypes: true });
    if (entries.length !== allowed.size || entries.some(e => !e.isFile() || !allowed.has(e.name)))
      throw Error(name + " 的发布附件缺失或有额外文件");
    const copy = suffix => {
      const file = name + "." + suffix;
      const data = readFileSync(join(dir, file));
      if (!data.length) throw Error(file + " 为空");
      writeFileSync(join(output, file), data, { flag: "wx" });
      sums.set(file, sha(data));
      return data;
    };
    const manifest = copy("json");
    if (manifest.length > 65536) throw Error(name + " 更新清单超出客户端上限");
    const envelope = JSON.parse(manifest);
    const { body, signature } = envelope;
    if (Object.keys(envelope).length !== 2 || typeof body !== "string" || typeof signature !== "string")
      throw Error(name + " 签名清单格式不符");
    checkSignature(keys[target], signature, version, Buffer.from(body));
    const release = JSON.parse(body);
    // 客户端使用 deny_unknown_fields，不能分发带额外字段的清单。
    if (Object.keys(release).length !== 7 || release.identifier !== "io.superoffer.desktop" ||
        release.target !== target || release.version !== version || !/^[a-f0-9]{64}$/.test(release.fingerprint) ||
        !Array.isArray(release.hosts) || release.hosts.some(host => !/^\d+\.\d+\.\d+$/.test(host)))
      throw Error(name + " 更新清单的应用、架构或版本不符");
    for (const file of files) {
      const bytes = copy(file);
      const sig = copy(file + ".sig").toString().trim();
      checkSignature(keys[target], sig, version, bytes);
      if (file === "dmg") continue;
      const ui = file === "ui.zip";
      const info = ui ? release.ui : release.full;
      if (Object.keys(info).length !== 3 || bytes.length > (ui ? 64 : 512) * 1024 * 1024 || bytes.length !== info.bytes ||
          sums.get(name + "." + file) !== info.sha256 || sig !== info.signature)
        throw Error(name + "." + file + " 与签名清单不符");
    }
  }
  const list = [...sums].map(([file, digest]) => digest + "  " + file).sort().join("\n") + "\n";
  writeFileSync(join(output, "SHA256SUMS.txt"), list, { flag: "wx" });
  sums.set("SHA256SUMS.txt", sha(list));
  return sums;
}

if (import.meta.main) {
  if (process.env.GITHUB_REF_TYPE === "tag") checkTag(process.env.GITHUB_REF_NAME);
  releaseKeys(process.env);
}
