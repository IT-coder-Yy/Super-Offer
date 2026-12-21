import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { acceptedRun, prepareRelease, sha } from "./verify-release.mjs";

// 只续传当前标签下、内容与本轮一致的草稿。绝不覆盖已发布附件。
export async function publishRelease(input, output, env, request = fetch) {
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: commit, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GH_TOKEN: token } = env;
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/tags/" + tag ||
      !commit || !token || !/^[1-9]\d*$/.test(run) || repo !== "IT-coder-Yy/Super-Offer") throw Error("仅允许本仓库的版本标签推送发布");
  const sums = prepareRelease(input, output, tag, env);
  const digest = sums.get("SHA256SUMS.txt");
  const marker = `<!-- super-offer:${run}:${env.SUPER_OFFER_ACCEPTED} -->`;
  const title = "Super-Offer " + tag;
  const api = "https://api.github.com/repos/" + repo;
  async function call(url, method = "GET", payload) {
    const binary = Buffer.isBuffer(payload);
    const response = await request(url, {
      method, redirect: "error", signal: AbortSignal.timeout(binary ? 300000 : 30000),
      headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
        "Content-Type": binary ? "application/octet-stream" : "application/json" },
      body: binary ? payload : JSON.stringify(payload),
    });
    if (!response.ok) throw Error(method + " " + url + " 失败，HTTP " + response.status);
    return response.json();
  }
  async function checkAndFindDraft() {
    // 只重跑发布任务时，预检输出仍是上一次的。上传前和公开前都要复核候选运行。
    if (env.SUPER_OFFER_ACCEPTED !== env.SUPER_OFFER_PREFLIGHT || (await acceptedRun(env, request)).sha256 !== digest)
      throw Error("验收登记已变化或发布附件与验收摘要不符");
    if ((await call(api + "/commits/tags/" + tag)).sha !== commit) throw Error("远端标签指向已变更");
    let found;
    for (let page = 1; ; page++) {
      const releases = await call(api + "/releases?per_page=100&page=" + page);
      for (const release of releases) {
        const other = release.tag_name;
        if (other === tag) {
          if (found || !release.draft) throw Error("已有同名发布或不匹配的草稿，停止发布");
          found = release;
        }
        if (!release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(other) &&
            other.localeCompare(tag, "en", { numeric: true }) > 0) throw Error("已有更高版本，停止发布");
      }
      if (releases.length < 100) return found;
    }
  }
  const link = (label, file) =>
    "[" + label + "](https://github.com/" + repo + "/releases/download/" + tag + "/super-offer-" + file + ")";
  const header = marker + "\n\n## 下载安装包\n\n" + [
    link("Windows x64", "x86_64-pc-windows-msvc.setup.exe"),
    link("macOS Intel", "x86_64-apple-darwin.dmg"),
    link("macOS Apple Silicon", "aarch64-apple-darwin.dmg"),
    link("Linux x64", "x86_64-unknown-linux-gnu.AppImage"),
  ].join(" · ") + "\n\n首次安装请选择上方对应平台。校验值见附件 SHA256SUMS.txt。";
  const existing = await checkAndFindDraft();
  const { artifacts } = await call(api + "/actions/runs/" + run + "/artifacts?name=release-draft.txt");
  if (artifacts.length !== (existing ? 1 : 0) || artifacts[0]?.expired) throw Error("草稿与本次运行的续传记录不符");
  const draft = existing ?? await call(api + "/releases", "POST", {
    tag_name: tag, target_commitish: commit, name: title, draft: true, prerelease: false,
    generate_release_notes: true, body: header + "\n\n",
  });
  function checkRelease(release, isDraft) {
    if (release.draft !== isDraft || release.prerelease !== false || release.tag_name !== tag ||
        release.target_commitish !== commit || release.name !== title || release.id !== draft.id ||
        release.author?.login !== "github-actions[bot]" || !release.body?.replaceAll("\r\n", "\n").startsWith(header) ||
        release.body !== draft.body || release.upload_url !== draft.upload_url)
      throw Error("发布来源不符或草稿状态已变化");
    const pending = new Map(sums);
    for (const file of release.assets) {
      if (file.state !== "uploaded" || !pending.has(file.name) || file.digest !== "sha256:" + pending.get(file.name))
        throw Error("草稿附件与本轮不符，请检查 " + file.name);
      pending.delete(file.name);
    }
    return pending;
  }
  const pending = checkRelease(draft, true);
  const upload = new URL(`https://uploads.github.com/repos/${repo}/releases/${draft.id}/assets`);
  if (!Number.isSafeInteger(draft.id) || draft.id <= 0 || draft.upload_url.split("{")[0] !== upload.href)
    throw Error("附件上传地址异常");
  // 正文含 GitHub 自动生成的说明。只在首次创建时保存 ID 和完整正文摘要，重试不能重新登记。
  const proof = draft.id + ":" + sha(draft.body);
  if (existing) {
    if (artifacts[0].digest !== "sha256:" + sha(proof)) throw Error("草稿 ID 或发布说明已变化");
  } else {
    writeFileSync(join(dirname(output), "release-draft.txt"), proof, { flag: "wx" });
  }
  for (const file of pending.keys()) {
    upload.searchParams.set("name", file);
    await call(upload.href, "POST", readFileSync(join(output, file)));
  }
  const url = api + "/releases/" + draft.id;
  if ((await checkAndFindDraft())?.id !== draft.id) throw Error("草稿状态已变化");
  if (checkRelease(await call(url), true).size) throw Error("远端附件尚未齐全");
  const published = await call(url, "PATCH", { draft: false, make_latest: "true" });
  if (checkRelease(published, false).size) throw Error("请复查远端发布状态");
  return published.html_url;
}

if (import.meta.main) console.log("已发布", await publishRelease(".s0-work/artifacts", ".s0-work/publish", process.env));
