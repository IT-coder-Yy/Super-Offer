import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { checkSignature, dmgProof, isVersion, projectVersion, publicKeyBytes, targets } from "./release.mjs";

const variables = {
  "x86_64-pc-windows-msvc": "UPDATE_WINDOWS_X64",
  "x86_64-apple-darwin": "UPDATE_MACOS_X64",
  "aarch64-apple-darwin": "UPDATE_MACOS_ARM64",
  "x86_64-unknown-linux-gnu": "UPDATE_LINUX_X64",
};
export const sha = bytes => createHash("sha256").update(bytes).digest("hex");

export function releaseKeys(env) {
  const keys = {};
  const seen = new Set();
  for (const target of Object.keys(targets)) {
    const name = variables[target];
    const value = env[name]?.trim() || "";
    if (!value) throw Error(name + " 未配置有效的更新公钥");
    const key = publicKeyBytes(value);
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
    if (files.includes("dmg")) allowed.add(name + ".dmg.proof.sig");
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
        release.target !== target || release.version !== version || typeof release.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(release.fingerprint) || !Array.isArray(release.hosts) || !release.hosts.every(isVersion))
      throw Error(name + " 更新清单的应用、架构或版本不符");
    for (const file of files) {
      const bytes = copy(file);
      const sig = copy(file + ".sig").toString().trim();
      checkSignature(keys[target], sig, version, bytes);
      if (file === "dmg") {
        const proof = readFileSync(join(dir, name + ".dmg.proof.sig"), "utf8").trim();
        checkSignature(keys[target], proof, version, dmgProof(target, manifest, bytes));
        continue;
      }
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

// 运行编号定位原件。即使重跑沿用同一编号，公开前仍要匹配验收过的全部附件摘要。
export async function acceptedRun(env, request = fetch) {
  const match = /^([1-9]\d*):([a-f0-9]{64})$/.exec(env.SUPER_OFFER_ACCEPTED || "");
  if (!match) throw Error("请先登记已验收的 SUPER_OFFER_ACCEPTED 运行编号和摘要");
  const [, id, sha256] = match;
  const response = await request(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runs/${id}`, {
    headers: { Authorization: "Bearer " + env.GH_TOKEN }, redirect: "error", signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error("无法读取验收记录，HTTP " + response.status);
  const run = await response.json();
  if (String(run.id) !== id || run.head_repository?.full_name !== env.GITHUB_REPOSITORY ||
      run.path?.replace(/@(?:refs\/heads\/)?main$/, "") !== ".github/workflows/package.yml" || run.event !== "workflow_dispatch" ||
      run.head_branch !== "main" || run.head_sha !== env.GITHUB_SHA ||
      run.status !== "completed" || run.conclusion !== "success")
    throw Error("验收记录必须来自同一提交在 main 上成功完成的手动候选构建");
  return { id, sha256 };
}

if (import.meta.main) {
  const env = process.env;
  if (process.argv[2] === "--candidate") {
    const sums = prepareRelease(".s0-work/artifacts", ".s0-work/publish", "v" + projectVersion(), env);
    appendFileSync(env.GITHUB_STEP_SUMMARY,
      `四架构验收通过后，将下方值登记到仓库变量 SUPER_OFFER_ACCEPTED。\n\n\`${env.GITHUB_RUN_ID}:${sums.get("SHA256SUMS.txt")}\`\n`);
  } else {
    releaseKeys(env);
    if (env.GITHUB_REF_TYPE === "tag") {
      checkTag(env.GITHUB_REF_NAME);
      const { id, sha256 } = await acceptedRun(env);
      appendFileSync(env.GITHUB_OUTPUT, `run=${id}\nsha256=${sha256}\n`);
    }
  }
}
