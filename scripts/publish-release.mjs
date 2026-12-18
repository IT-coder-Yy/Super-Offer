import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prepareRelease } from "./verify-release.mjs";

// 只续传当前标签下、内容与本轮一致的草稿。绝不覆盖已发布附件。
export async function publishRelease(input, output, env, request = fetch) {
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: commit, GITHUB_REPOSITORY: repo, GH_TOKEN: token } = env;
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/tags/" + tag ||
      !commit || !token || repo !== "IT-coder-Yy/Super-Offer") throw Error("仅允许本仓库的版本标签推送发布");
  const sums = prepareRelease(input, output, tag, env);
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
  async function checkRef() {
    if ((await call(api + "/commits/tags/" + tag)).sha !== commit) throw Error("远端标签指向已变更");
  }
  await checkRef();
  let draft;
  for (let page = 1; ; page++) {
    const releases = await call(api + "/releases?per_page=100&page=" + page);
    for (const release of releases) {
      const other = release.tag_name;
      if (other === tag) {
        if (draft || !release.draft || release.target_commitish !== commit || release.name !== "Super-Offer " + tag)
          throw Error("已有同名发布或不匹配的草稿，停止发布");
        draft = release;
      }
      if (!release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(other) &&
          other.localeCompare(tag, "en", { numeric: true }) > 0) throw Error("已有更高版本，停止发布");
    }
    if (releases.length < 100) break;
  }
  const link = (label, file) =>
    "[" + label + "](https://github.com/" + repo + "/releases/download/" + tag + "/super-offer-" + file + ")";
  draft ??= await call(api + "/releases", "POST", {
    tag_name: tag, target_commitish: commit, name: "Super-Offer " + tag, draft: true, generate_release_notes: true,
    body: "## 下载安装包\n\n" + [
      link("Windows x64", "x86_64-pc-windows-msvc.setup.exe"),
      link("macOS Intel", "x86_64-apple-darwin.dmg"),
      link("macOS Apple Silicon", "aarch64-apple-darwin.dmg"),
      link("Linux x64", "x86_64-unknown-linux-gnu.AppImage"),
    ].join(" · ") + "\n\n首次安装请选择上方对应平台。校验值见附件 SHA256SUMS.txt。\n\n",
  });
  function checkDraft(release) {
    if (!release.draft || release.tag_name !== tag || release.id !== draft.id) throw Error("草稿状态已变化");
    const pending = new Map(sums);
    for (const file of release.assets) {
      if (file.state !== "uploaded" || !pending.has(file.name) || file.digest !== "sha256:" + pending.get(file.name))
        throw Error("草稿附件与本轮不符，请检查 " + file.name);
      pending.delete(file.name);
    }
    return pending;
  }
  const upload = new URL(draft.upload_url.split("{")[0]);
  if (upload.origin !== "https://uploads.github.com") throw Error("附件上传地址异常");
  for (const file of checkDraft(draft).keys()) {
    upload.searchParams.set("name", file);
    await call(upload.href, "POST", readFileSync(join(output, file)));
  }
  const url = api + "/releases/" + draft.id;
  if (checkDraft(await call(url)).size) throw Error("远端附件尚未齐全");
  await checkRef();
  const published = await call(url, "PATCH", { draft: false, prerelease: false, make_latest: "true" });
  if (published.draft || published.tag_name !== tag) throw Error("请复查远端发布状态");
  return published.html_url;
}

if (import.meta.main) console.log("已发布", await publishRelease(".s0-work/artifacts", ".s0-work/publish", process.env));
